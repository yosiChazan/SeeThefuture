import { Alert, Badge, Box, Button, Center, CloseButton, FileInput, Group, Loader, Modal, Paper, Select, Stack, Table, Text, Textarea, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconFileZip, IconSend } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { unzipSync } from 'fflate';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useAccess } from '../lib/access';
import type { Country } from '../lib/types';
import { must, supabase } from '../lib/supabase';
import { importKeys, parseWaExport, senders, type WaExportMessage } from '../lib/waExport';
import { Thumb } from '../pages/TeamLog';
import { useStaff } from './ManualTopics';

// The apartment's conversation (SPEC decision 322): every team-log line on this apartment (from the
// team bot in WhatsApp, from the system, and imported) as one chat, oldest first. A line written
// here is saved in the conversation. The chat of the client's old WhatsApp group comes in from the
// ZIP of WhatsApp's "export chat": its messages join the conversation at the time they were sent,
// under the sender's name as written in the group, with the pictures and files of an export "with
// media". Importing the same file again, or a later export of the same group, adds only what is new.

interface Line {
  id: string; created_at: string; source: 'whatsapp' | 'system' | 'import'; author_user_id: string | null; author_name: string;
  body: string | null; media_path: string | null; media_kind: string | null; reply_to: string | null;
}
const COLS = 'id, created_at, source, author_user_id, author_name, body, media_path, media_kind, reply_to';
const LIMIT = 3000;

const MIME: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', '3gp': 'video/3gpp', mov: 'video/quicktime', opus: 'audio/ogg', ogg: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', pdf: 'application/pdf' };
const kindOf = (f: string) => { const e = f.split('.').pop()!.toLowerCase(); return /^(jpe?g|png|gif)$/.test(e) ? 'image' : e === 'webp' ? 'sticker' : /^(mp4|3gp|mov)$/.test(e) ? 'video' : /^(opus|ogg|mp3|m4a|aac)$/.test(e) ? 'audio' : 'document'; };

const COLORS = ['blue', 'grape', 'teal', 'orange', 'pink', 'indigo', 'cyan', 'lime', 'red', 'violet'];
const colorOf = (name: string) => COLORS[[...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % COLORS.length];

export function PropertyChat({ propertyId, country, ownerId }: { propertyId: string; country: Country; ownerId: string | null }) {
  const access = useAccess();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [importing, setImporting] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const canEdit = access.canEdit(country);
  // Mine: what I wrote, from here or from my phone through the team bot (the bot member is linked to my user).
  const me = useQuery({ queryKey: ['me'], staleTime: Infinity, queryFn: async () => (await supabase.auth.getUser()).data.user?.id ?? null });

  const lines = useQuery({
    queryKey: ['property-chat', propertyId],
    queryFn: async () => (must(await supabase.from('team_log').select(COLS).eq('property_id', propertyId)
      .order('created_at', { ascending: false }).limit(LIMIT)) as unknown as Line[]).reverse(),
  });
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [lines.data?.length]);
  // The people of the conversation (decisions 331, 332), added by hand: only they get its lines from
  // the team bot, those with a WhatsApp number in the users screen.
  const members = useQuery({
    queryKey: ['property-chat-members', propertyId],
    queryFn: async () => must(await supabase.rpc('property_chat_members', { p_property: propertyId })) as { user_id: string; name: string; on_whatsapp: boolean }[],
  });
  const staff = useStaff();
  const membersChange = useMutation({
    mutationFn: async ({ user, add }: { user: string; add: boolean }) => must(add
      ? await supabase.from('chat_members').insert({ property_id: propertyId, user_id: user })
      : await supabase.from('chat_members').delete().eq('property_id', propertyId).eq('user_id', user)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['property-chat-members', propertyId] }),
  });

  const write = useMutation({
    mutationFn: async (body: string) => {
      const { data: u } = await supabase.auth.getUser();
      const row = must(await supabase.from('team_log').insert({
        source: 'system', author_user_id: u.user?.id, author_name: access.displayName || 'המשרד', body,
        party_id: ownerId, property_id: propertyId, country_code: country, assigned_at: new Date().toISOString(),
      }).select('id').single()) as { id: string };
      // To the conversation's members on WhatsApp too (decision 333).
      const { data, error } = await supabase.functions.invoke(`whatsapp-webhook?notify=${row.id}`, { body: {} });
      if (error) return { sent: -1 };
      return { sent: Number((data as { sent?: number })?.sent ?? 0) };
    },
    onSuccess: (r) => {
      notifications.show(r.sent > 0
        ? { color: 'green', message: `נשמר ונשלח בוואטסאפ ל-${r.sent === 1 ? 'אדם אחד' : `${r.sent} אנשים`}.` }
        : r.sent === 0
          ? { color: 'yellow', message: 'נשמר, אבל לא נשלח בוואטסאפ: אין בשיחה מישהו אחר עם מספר, או שלא כתב לבוט ב-24 השעות האחרונות.' }
          : { color: 'red', message: 'נשמר, אבל השליחה בוואטסאפ נכשלה.' });
      setText(''); qc.invalidateQueries({ queryKey: ['property-chat', propertyId] }); qc.invalidateQueries({ queryKey: ['team-log'] }); },
  });

  const data = lines.data ?? [];
  return (
    <Stack gap="sm">
      <Group justify="space-between">
        <Text size="sm" c="dimmed">כל מה שנכתב על הדירה: מבוט הצוות בוואטסאפ, מהמערכת, ומהקבוצה הישנה שיובאה.</Text>
        {canEdit && ownerId && <Button size="xs" variant="light" leftSection={<IconFileZip size={14} />} onClick={() => setImporting(true)}>ייבוא שיחה מקבוצת וואטסאפ</Button>}
      </Group>
      {members.data && (
        <Group gap={6}>
          <Text size="sm" fw={600}>בשיחה:</Text>
          {members.data.map((m) => (
            <Tooltip key={m.user_id} label={m.on_whatsapp ? 'מקבל את ההודעות בוואטסאפ' : 'אין לו מספר וואטסאפ במסך המשתמשים, ולכן הוא רואה רק כאן'}>
              <Badge variant="light" color={m.on_whatsapp ? colorOf(m.name) : 'gray'} radius="sm"
                rightSection={canEdit ? <CloseButton size="xs" aria-label={`הסרת ${m.name}`} onClick={() => membersChange.mutate({ user: m.user_id, add: false })} /> : undefined}>
                {m.name}{m.on_whatsapp ? '' : ' (בלי וואטסאפ)'}
              </Badge>
            </Tooltip>
          ))}
          {!members.data.length && <Text size="sm" c="dimmed">עוד אף אחד. רק מי שבשיחה מקבל את ההודעות על הדירה מהבוט.</Text>}
          {canEdit && (
            <Select size="xs" w={170} placeholder="+ הוספה לשיחה" searchable value={null} nothingFoundMessage="לא נמצא"
              data={(staff.data ?? []).filter((x) => !members.data.some((m) => m.user_id === x.user_id)).map((x) => ({ value: x.user_id, label: x.display_name }))}
              onChange={(v) => v && membersChange.mutate({ user: v, add: true })} />
          )}
        </Group>
      )}
      {membersChange.error && <Text size="xs" c="red">{(membersChange.error as Error).message}</Text>}
      <Paper withBorder radius="md" p="sm" bg="var(--mantine-color-gray-0)" style={{ height: 'calc(100vh - 340px)', minHeight: 320, overflowY: 'auto' }}>
        {lines.isLoading ? <Center h="100%"><Loader size="sm" /></Center>
          : !data.length ? <Center h="100%"><Text c="dimmed" size="sm">אין עדיין הודעות על הדירה</Text></Center>
          : <Stack gap={6}>
            {data.length >= LIMIT && <Text size="xs" c="dimmed" ta="center">מוצגות {LIMIT} ההודעות האחרונות</Text>}
            {data.map((l, i) => {
              const day = dayjs(l.created_at).format('DD.MM.YYYY');
              const newDay = i === 0 || dayjs(data[i - 1].created_at).format('DD.MM.YYYY') !== day;
              const mine = !!me.data && l.author_user_id === me.data;
              const sameAuthor = !newDay && i > 0 && data[i - 1].author_name === l.author_name;
              return (
                <Fragment key={l.id}>
                  {newDay && <Center my={4}><Badge variant="white" color="gray" radius="sm">{day}</Badge></Center>}
                  <Box style={{ alignSelf: mine ? 'flex-start' : 'flex-end', maxWidth: '75%' }}>
                    <Paper radius="md" px="sm" py={6} shadow="xs" bg={mine ? 'var(--mantine-color-green-0)' : 'white'}>
                      {!sameAuthor && <Text size="xs" fw={700} c={colorOf(l.author_name)}>{l.author_name}</Text>}
                      {l.media_path && <Box my={4}><Thumb path={l.media_path} kind={l.media_kind} /></Box>}
                      {l.body && <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} dir="auto">{l.body}</Text>}
                      <Group gap={6} justify="flex-end">
                        {l.source === 'import' && <Text size="10px" c="dimmed">מהקבוצה</Text>}
                        {l.source === 'whatsapp' && <Text size="10px" c="dimmed">בוואטסאפ</Text>}
                        {l.source === 'system' && <Text size="10px" c="dimmed">מהמערכת</Text>}
                        <Text size="10px" c="dimmed">{dayjs(l.created_at).format('HH:mm')}</Text>
                      </Group>
                    </Paper>
                  </Box>
                </Fragment>
              );
            })}
            <div ref={bottom} />
          </Stack>}
      </Paper>
      {canEdit && ownerId && (
        <Group align="flex-end" gap="xs" wrap="nowrap">
          <Textarea style={{ flex: 1 }} autosize minRows={1} maxRows={6} placeholder="כתיבת הודעה על הדירה" value={text} onChange={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && text.trim()) { e.preventDefault(); write.mutate(text.trim()); } }} />
          <Button leftSection={<IconSend size={16} />} disabled={!text.trim()} loading={write.isPending} onClick={() => write.mutate(text.trim())}>שליחה</Button>
        </Group>
      )}
      {write.error && <Text size="xs" c="red">{(write.error as Error).message}</Text>}
      {!ownerId && <Text size="xs" c="dimmed">לדירה אין בעלים נוכחי, ולכן אי אפשר לכתוב או לייבא כאן.</Text>}
      {importing && ownerId && <ChatImport propertyId={propertyId} country={country} ownerId={ownerId} onClose={() => setImporting(false)} />}
    </Stack>
  );
}

interface Parsed { name: string; text: string; msgs: WaExportMessage[]; files: Record<string, Uint8Array> }

function ChatImport({ propertyId, country, ownerId, onClose }: { propertyId: string; country: string; ownerId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function read(file: File | null) {
    setError(null); setParsed(null);
    if (!file) return;
    try {
      const all = unzipSync(new Uint8Array(await file.arrayBuffer()));
      const txt = Object.keys(all).find((k) => k.toLowerCase().endsWith('.txt'));
      if (!txt) throw new Error('בקובץ אין את קובץ הטקסט של השיחה. צריך את קובץ ה-ZIP שוואטסאפ יוצר ב"ייצוא צ\'אט".');
      const text = new TextDecoder().decode(all[txt]);
      const msgs = parseWaExport(text);
      if (!msgs.length) throw new Error('לא נמצאו הודעות בקובץ');
      const files: Record<string, Uint8Array> = {};
      for (const [k, v] of Object.entries(all)) if (k !== txt) files[k.split('/').pop()!] = v;
      const base = /^_?chat\.txt$/i.test(txt.replace(/^.*\//, '')) ? file.name.replace(/\.zip$/i, '') : txt.replace(/^.*\//, '');
      const name = base.replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/\.txt$/i, '').replace(/^(WhatsApp Chat with|WhatsApp Chat -|צ'אט WhatsApp עם|צ׳אט WhatsApp עם)\s*/i, '');
      setParsed({ name, text, msgs, files });
    } catch (e) { setError((e as Error).message); }
  }

  // Day and month the other way round (an export from a phone in English writes the month first).
  const swap = () => setParsed((p) => {
    if (!p) return p;
    const first = p.msgs[0];
    const asMonth = parseWaExport(p.text, 'month');
    const msgs = asMonth[0] && first && asMonth[0].at.getTime() !== first.at.getTime() ? asMonth : parseWaExport(p.text, 'day');
    return { ...p, msgs };
  });

  async function run() {
    if (!parsed) return;
    setBusy(true); setError(null);
    try {
      const { data: u } = await supabase.auth.getUser();
      const keys = await importKeys(propertyId, parsed.msgs);
      // What an earlier import of this group already brought.
      const have = new Set<string>();
      for (let i = 0; i < keys.length; i += 200) {
        const got = must(await supabase.from('team_log').select('import_key').in('import_key', keys.slice(i, i + 200))) as { import_key: string }[];
        for (const g of got) have.add(g.import_key);
      }
      const rows = [];
      let files = 0, missing = 0;
      for (let i = 0; i < parsed.msgs.length; i++) {
        const m = parsed.msgs[i];
        if (have.has(keys[i])) continue;
        setProgress(`${i + 1} מתוך ${parsed.msgs.length}`);
        let media_path: string | null = null;
        if (m.file && parsed.files[m.file]) {
          const ext = m.file.split('.').pop()!.toLowerCase();
          const path = `import/team/${propertyId}/${keys[i].slice(3)}.${ext}`;
          const up = await supabase.storage.from('whatsapp').upload(path, parsed.files[m.file], { contentType: MIME[ext] ?? 'application/octet-stream' });
          if (!up.error || /exists|duplicate/i.test(up.error.message)) { media_path = path; files++; }
        }
        // A file the export left out ("without media"): its name stays as the text.
        const body = m.text || (m.file && !media_path ? `📎 ${m.file}` : null);
        if (m.file && !media_path) missing++;
        if (!body && !media_path) continue;
        rows.push({
          source: 'import', import_key: keys[i], imported_by: u.user?.id, author_name: m.sender.slice(0, 200), body: body?.slice(0, 5000) ?? null,
          media_path, media_kind: media_path ? kindOf(m.file!) : null, created_at: m.at.toISOString(),
          party_id: ownerId, property_id: propertyId, country_code: country, assigned_at: new Date().toISOString(),
        });
      }
      setProgress('שומר...');
      for (let i = 0; i < rows.length; i += 300) {
        must(await supabase.from('team_log').upsert(rows.slice(i, i + 300), { onConflict: 'import_key', ignoreDuplicates: true }));
      }
      qc.invalidateQueries({ queryKey: ['property-chat', propertyId] });
      qc.invalidateQueries({ queryKey: ['team-log'] });
      notifications.show({
        color: 'teal',
        message: `יובאו ${rows.length} הודעות${files ? `, עם ${files} קבצים` : ''}${have.size ? `. ${have.size} כבר היו בשיחה` : ''}${missing ? `. ${missing} קבצים לא היו בקובץ (ייצוא בלי מדיה)` : ''}.`,
      });
      onClose();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); setProgress(''); }
  }

  const first = parsed?.msgs[0], last = parsed?.msgs[parsed.msgs.length - 1];
  return (
    <Modal opened onClose={busy ? () => {} : onClose} title="ייבוא שיחה מקבוצת וואטסאפ" size="lg">
      <Stack>
        <Text size="sm">בקבוצה בוואטסאפ: ⋮ ← עוד ← ייצוא צ'אט (באייפון: שם הקבוצה ← ייצוא צ'אט). עדיף "כולל מדיה", כדי שגם התמונות והקבצים ייכנסו. את קובץ ה-ZIP מעלים כאן.</Text>
        <FileInput label="קובץ ה-ZIP" accept=".zip,application/zip" placeholder="בחירת קובץ" onChange={read} leftSection={<IconFileZip size={16} />} disabled={busy} />
        {error && <Alert color="red">{error}</Alert>}
        {parsed && first && last && (
          <>
            <Text size="sm"><b>{parsed.name}</b>: {parsed.msgs.length} הודעות, מ-{dayjs(first.at).format('DD.MM.YYYY')} עד {dayjs(last.at).format('DD.MM.YYYY')}.</Text>
            <Group gap="xs">
              <Text size="xs" c="dimmed">התאריכים לא נכונים?</Text>
              <Button size="compact-xs" variant="default" onClick={swap} disabled={busy}>החלפת יום וחודש</Button>
            </Group>
            <Table withTableBorder verticalSpacing={4}>
              <Table.Thead><Table.Tr><Table.Th>מי כתב</Table.Th><Table.Th>הודעות</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>{senders(parsed.msgs).slice(0, 12).map((s) => <Table.Tr key={s.name}><Table.Td>{s.name}</Table.Td><Table.Td>{s.count}</Table.Td></Table.Tr>)}</Table.Tbody>
            </Table>
            <Text size="xs" c="dimmed">כל ההודעות נכנסות לשיחה של הדירה הזו, בתאריך ובשעה שבהם נשלחו ובשם השולח כפי שהופיע בקבוצה. אם הקבוצה הייתה על כמה דירות של הלקוח, אפשר לייבא אותה בכל דירה. ייבוא חוזר של אותו קובץ, או של ייצוא מאוחר יותר של אותה קבוצה, מוסיף רק את מה שחדש.</Text>
            <Group justify="flex-end">
              {busy && <Text size="xs" c="dimmed">{progress}</Text>}
              <Button onClick={run} loading={busy}>ייבוא {parsed.msgs.length} הודעות</Button>
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  );
}

import { Alert, Anchor, Badge, Button, Group, Image, Paper, Select, Stack, Switch, Table, Text, TextInput, Textarea, Title } from '@mantine/core';
import { IconCheck, IconMessageReply, IconRobot } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PartyLink } from '../components/EntityLinks';
import { useStaff } from '../components/ManualTopics';
import { PropertyAnchor } from '../components/PropertyAnchor';
import { useAccess } from '../lib/access';
import { must, supabase } from '../lib/supabase';

// The team log (decision 309): everything employees and local managers wrote to the team bot on
// WhatsApp, and the office's answers from here, by client and apartment. Filters: employee (for
// management), client, apartment, dates, open only. Lines still waiting for their apartment are
// on top, to be placed by hand. The admin lists the numbers the bot answers and sets apartment codes.

interface Line {
  id: string; created_at: string; source: 'whatsapp' | 'system' | 'import'; author_user_id: string | null; author_phone: string | null; author_name: string;
  body: string | null; media_path: string | null; media_kind: string | null; party_id: string | null; property_id: string | null;
  country_code: string | null; assigned_at: string | null; reply_to: string | null; done_at: string | null;
  party: { id: string; display_name: string } | null;
  property: { id: string; unit_no: string; short_code: string | null; building: { name: string; address: string | null; city: { name_he: string } } } | null;
}
const COLS = `id, created_at, source, author_user_id, author_phone, author_name, body, media_path, media_kind, party_id, property_id, country_code,
  assigned_at, reply_to, done_at, party:parties(id, display_name), property:properties(id, unit_no, short_code, building:buildings(name, name_he, address, city:cities(name_he)))`;

const aptName = (p: NonNullable<Line['property']>) => `${p.short_code ? p.short_code + ' · ' : ''}${p.building.address || p.building.name}, דירה ${p.unit_no} · ${p.building.city.name_he}`;

export function Thumb({ path, kind }: { path: string; kind: string | null }) {
  const url = useQuery({ queryKey: ['wa-media', path], staleTime: 50 * 60_000, queryFn: async () => (await supabase.storage.from('whatsapp').createSignedUrl(path, 3600)).data?.signedUrl ?? null });
  if (!url.data) return null;
  if (kind === 'image' || kind === 'sticker') return <Anchor href={url.data} target="_blank"><Image src={url.data} w={120} h={84} fit="cover" radius="sm" alt="תמונה מההודעה" /></Anchor>;
  return <Anchor href={url.data} target="_blank" size="sm">{kind === 'audio' ? 'הקלטה' : kind === 'video' ? 'סרטון' : 'קובץ'}</Anchor>;
}

export function TeamLog() {
  const access = useAccess();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [author, setAuthor] = useState<string | null>(null);
  const client = params.get('client');
  const [apartment, setApartment] = useState<string | null>(null);
  const [from, setFrom] = useState(dayjs().subtract(30, 'day').format('YYYY-MM-DD'));
  const [to, setTo] = useState(dayjs().format('YYYY-MM-DD'));
  const [openOnly, setOpenOnly] = useState(false);
  const [replying, setReplying] = useState<string | null>(null);
  const [reply, setReply] = useState('');

  const lines = useQuery({
    queryKey: ['team-log', from, to],
    queryFn: async () => must(await supabase.from('team_log').select(COLS)
      .gte('created_at', dayjs(from).startOf('day').toISOString()).lte('created_at', dayjs(to).endOf('day').toISOString())
      .order('created_at', { ascending: false }).limit(1000)) as unknown as Line[],
  });
  const pending = useQuery({
    queryKey: ['team-log', 'pending'],
    queryFn: async () => must(await supabase.from('team_log').select(COLS).is('assigned_at', null).order('created_at').limit(200)) as unknown as Line[],
  });

  const all = useMemo(() => (lines.data ?? []).filter((l) => l.assigned_at), [lines.data]);
  const clients = useMemo(() => [...new Map(all.filter((l) => l.party).map((l) => [l.party!.id, l.party!.display_name])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'he')), [all]);
  const apartments = useMemo(() => [...new Map(all.filter((l) => l.property && (!client || l.party_id === client)).map((l) => [l.property!.id, aptName(l.property!)])).entries()], [all, client]);
  const authors = useMemo(() => [...new Set(all.map((l) => l.author_name))].sort((a, b) => a.localeCompare(b, 'he')), [all]);
  const byEmployee = access.isAdmin || access.isManagement;
  const shown = all.filter((l) => (!client || l.party_id === client) && (!apartment || l.property_id === apartment || (apartment === 'general' && !l.property_id))
    && (!author || l.author_name === author) && (!openOnly || (!l.done_at && l.source === 'whatsapp')));

  const done = useMutation({
    mutationFn: async (l: Line) => must(await supabase.from('team_log').update({ done_at: l.done_at ? null : new Date().toISOString() }).eq('id', l.id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['team-log'] }),
  });
  // An answer: a line in the log, and (to someone who wrote from WhatsApp) the same text to their WhatsApp.
  const answer = useMutation({
    mutationFn: async ({ l, text }: { l: Line; text: string }) => {
      const me = access.displayName || 'המשרד';
      const { data: u } = await supabase.auth.getUser();
      must(await supabase.from('team_log').insert({
        source: 'system', author_user_id: u.user?.id, author_name: me, body: text, party_id: l.party_id, property_id: l.property_id, country_code: l.country_code,
        assigned_at: new Date().toISOString(), reply_to: l.id,
      }));
      if (l.source === 'whatsapp' && l.author_phone) {
        const { data: conv } = await supabase.from('conversations').select('id').eq('wa_phone', l.author_phone).maybeSingle();
        if (conv) {
          const where = `${l.party?.display_name ?? ''}${l.property ? ', ' + (l.property.short_code ?? `דירה ${l.property.unit_no}`) : ''}`;
          const { error } = await supabase.functions.invoke('whatsapp-send', { body: { conversation_id: conv.id, text: `*${me}* (על ${where}):\n${text}` } });
          if (error) throw new Error('התשובה נשמרה בהודעות הצוות, אבל לא נשלחה בוואטסאפ (אולי עברו 24 שעות מההודעה האחרונה שלו)');
        }
      }
    },
    onSuccess: () => { setReplying(null); setReply(''); qc.invalidateQueries({ queryKey: ['team-log'] }); },
  });

  const card = (l: Line) => (
    <Paper key={l.id} withBorder p="sm" radius="md">
      <Group align="flex-start" wrap="nowrap" gap="md">
        {l.media_path && <Thumb path={l.media_path} kind={l.media_kind} />}
        <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
          <Group gap={8} wrap="wrap">
            <Text fw={700} size="sm">{l.author_name}</Text>
            <Badge size="sm" variant="light" color={l.source === 'whatsapp' ? 'green' : l.source === 'import' ? 'gray' : 'blue'}>{l.source === 'whatsapp' ? 'בוואטסאפ' : l.source === 'import' ? 'מהקבוצה הישנה' : 'מהמערכת'}</Badge>
            <Text size="xs" c="dimmed">{dayjs(l.created_at).format('DD.MM HH:mm')}</Text>
            {l.party && <PartyLink party={l.party} size="sm" />}
            {l.property ? <PropertyAnchor id={l.property.id} size="sm"><Badge size="sm" variant="light" style={{ cursor: 'pointer' }}>{aptName(l.property)}</Badge></PropertyAnchor>
              : l.party && <Badge size="sm" variant="light" color="gray">כללי ללקוח</Badge>}
            {l.source === 'whatsapp' && l.assigned_at && (l.done_at ? <Badge size="sm" variant="light" color="teal">טופל</Badge> : <Badge size="sm" variant="light" color="orange">פתוח</Badge>)}
            {l.reply_to && <Text size="xs" c="dimmed">תשובה</Text>}
          </Group>
          {l.body && <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} dir="auto">{l.body}</Text>}
          {l.assigned_at && l.source === 'whatsapp' && (
            <Group gap={6} mt={4}>
              <Button size="compact-xs" variant="default" leftSection={<IconMessageReply size={14} />} onClick={() => { setReplying(replying === l.id ? null : l.id); setReply(''); }}>תשובה</Button>
              <Button size="compact-xs" variant="default" leftSection={<IconCheck size={14} />} loading={done.isPending && done.variables?.id === l.id} onClick={() => done.mutate(l)}>{l.done_at ? 'פתיחה מחדש' : 'סימון שטופל'}</Button>
            </Group>
          )}
          {replying === l.id && (
            <Stack gap={6} mt={4}>
              <Textarea autosize minRows={2} value={reply} onChange={(e) => setReply(e.currentTarget.value)} placeholder={l.author_phone ? 'התשובה תישמר כאן ותישלח לו בוואטסאפ' : 'התשובה תישמר כאן'} />
              {answer.error && <Text size="xs" c="red">{(answer.error as Error).message}</Text>}
              <Group gap={6}><Button size="xs" disabled={!reply.trim()} loading={answer.isPending} onClick={() => answer.mutate({ l, text: reply.trim() })}>שליחה</Button></Group>
            </Stack>
          )}
        </Stack>
      </Group>
    </Paper>
  );

  return (
    <Stack gap="md">
      <Group gap="sm" align="baseline">
        <Title order={2}>הודעות הצוות</Title>
        <Text c="dimmed" size="sm">מה שנכתב לבוט הצוות בוואטסאפ, ותשובות מהמערכת, לפי לקוח ודירה</Text>
      </Group>

      <Paper withBorder p="sm">
        <Group gap="sm" align="flex-end" wrap="wrap">
          {byEmployee && <Select label="עובד" placeholder="כל העובדים" clearable data={authors} value={author} onChange={setAuthor} w={170} />}
          <Select label="לקוח" placeholder="כל הלקוחות" clearable searchable data={clients.map(([value, label]) => ({ value, label }))} value={client}
            onChange={(v) => { setApartment(null); const p = new URLSearchParams(params); if (v) p.set('client', v); else p.delete('client'); setParams(p, { replace: true }); }} w={200} />
          <Select label="דירה" placeholder="כל הדירות" clearable searchable data={[...apartments.map(([value, label]) => ({ value, label })), ...(client ? [{ value: 'general', label: 'כללי ללקוח' }] : [])]}
            value={apartment} onChange={setApartment} w={260} />
          <TextInput label="מתאריך" type="date" value={from} onChange={(e) => setFrom(e.currentTarget.value)} w={150} />
          <TextInput label="עד" type="date" value={to} onChange={(e) => setTo(e.currentTarget.value)} w={150} />
          <Group gap={4}>
            <Button size="xs" variant="light" onClick={() => { setFrom(dayjs().subtract(7, 'day').format('YYYY-MM-DD')); setTo(dayjs().format('YYYY-MM-DD')); }}>שבוע</Button>
            <Button size="xs" variant="light" onClick={() => { setFrom(dayjs().subtract(30, 'day').format('YYYY-MM-DD')); setTo(dayjs().format('YYYY-MM-DD')); }}>חודש אחרון</Button>
          </Group>
          <Switch label="רק פתוחים" checked={openOnly} onChange={(e) => setOpenOnly(e.currentTarget.checked)} />
        </Group>
      </Paper>

      {!!pending.data?.length && <Pending lines={pending.data} />}

      {lines.isLoading ? <Text c="dimmed">טוען…</Text> : lines.error ? <Alert color="red">{(lines.error as Error).message}</Alert> : (
        <Stack gap="xs">
          <Text size="sm" c="dimmed">{shown.length === 1 ? 'הודעה אחת' : `${shown.length} הודעות`} · מהחדשה לישנה</Text>
          {shown.map(card)}
          {!shown.length && <Text c="dimmed" size="sm">אין הודעות שמתאימות לסינון</Text>}
        </Stack>
      )}

      {access.isAdmin && <BotSettings />}
    </Stack>
  );
}

// Lines the writer did not place: choose the client and the apartment here.
function Pending({ lines }: { lines: Line[] }) {
  const qc = useQueryClient();
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<Record<string, string | null>>({});
  const props = useQuery({
    queryKey: ['team-log-apartments'],
    queryFn: async () => must(await supabase.from('properties').select('id, unit_no, short_code, country_code, building:buildings(name, name_he, address, city:cities(name_he)), ownerships(party_id, valid_to, share_pct, party:parties(id, display_name))')) as unknown as
      { id: string; unit_no: string; short_code: string | null; country_code: string; building: { name: string; address: string | null; city: { name_he: string } }; ownerships: { party_id: string; valid_to: string | null; share_pct: number; party: { id: string; display_name: string } }[] }[],
  });
  const options = useMemo(() => (props.data ?? []).flatMap((p) => {
    const o = p.ownerships.filter((x) => !x.valid_to || x.valid_to >= dayjs().format('YYYY-MM-DD')).sort((a, b) => b.share_pct - a.share_pct)[0];
    return o ? [{ value: p.id, label: `${o.party.display_name} · ${aptName(p)}`, party: o.party_id, country: p.country_code }] : [];
  }).sort((a, b) => a.label.localeCompare(b.label, 'he')), [props.data]);
  const place = useMutation({
    mutationFn: async ({ id, value }: { id: string; value: string }) => {
      const o = options.find((x) => x.value === value)!;
      must(await supabase.from('team_log').update({ party_id: o.party, property_id: o.value, country_code: o.country, assigned_at: new Date().toISOString() }).eq('id', id));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['team-log'] }),
  });
  return (
    <Paper withBorder p="sm" style={{ background: 'var(--mantine-color-orange-0)', borderColor: 'var(--mantine-color-orange-3)' }}>
      <Text fw={700} c="orange.9" mb={6}>ממתין לשיוך: {lines.length === 1 ? 'הודעה אחת' : `${lines.length} הודעות`}</Text>
      <Text size="xs" c="dimmed" mb="xs">נשלחו לבוט ולא נבחרה להן דירה. בוחרים כאן לקוח ודירה.</Text>
      <Stack gap={6}>
        {lines.map((l) => (
          <Group key={l.id} gap="sm" wrap="wrap" align="center">
            <Text size="sm" fw={600}>{l.author_name}</Text>
            <Text size="xs" c="dimmed">{dayjs(l.created_at).format('DD.MM HH:mm')}</Text>
            {l.media_path && <Thumb path={l.media_path} kind={l.media_kind} />}
            <Text size="sm" style={{ flex: 1, minWidth: 160 }} lineClamp={2} dir="auto">{l.body}</Text>
            <Select size="xs" w={320} searchable placeholder="לקוח · דירה" data={options} value={pick[l.id] ?? null} searchValue={q} onSearchChange={setQ}
              onChange={(v) => setPick((p) => ({ ...p, [l.id]: v }))} nothingFoundMessage="לא נמצא" />
            <Button size="xs" disabled={!pick[l.id]} loading={place.isPending && place.variables?.id === l.id} onClick={() => place.mutate({ id: l.id, value: pick[l.id]! })}>שיוך</Button>
          </Group>
        ))}
      </Stack>
    </Paper>
  );
}

// The admin: which numbers the bot answers (a trial starts with one), and apartment codes.
function BotSettings() {
  const qc = useQueryClient();
  const staff = useStaff();
  const members = useQuery({
    queryKey: ['team-bot-members'],
    queryFn: async () => must(await supabase.from('team_bot_members').select('phone, name, user_id, party_id, active').order('name')) as { phone: string; name: string; user_id: string | null; party_id: string | null; active: boolean }[],
  });
  const managers = useQuery({
    queryKey: ['team-bot-managers'],
    queryFn: async () => must(await supabase.from('parties').select('id, display_name, management_agreements!management_agreements_manager_party_id_fkey(id)').limit(1000)) as unknown as { id: string; display_name: string; management_agreements: { id: string }[] }[],
  });
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [user, setUser] = useState<string | null>(null);
  const [manager, setManager] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: async () => {
      const digits = phone.replace(/\D/g, '').replace(/^0/, '972');
      must(await supabase.from('team_bot_members').upsert({ phone: `+${digits}`, name: name.trim(), user_id: user, party_id: manager, active: true }));
    },
    onSuccess: () => { setPhone(''); setName(''); setUser(null); setManager(null); qc.invalidateQueries({ queryKey: ['team-bot-members'] }); },
  });
  const toggle = useMutation({
    mutationFn: async (m: { phone: string; active: boolean }) => must(await supabase.from('team_bot_members').update({ active: !m.active }).eq('phone', m.phone)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['team-bot-members'] }),
  });
  const staffName = (id: string | null) => staff.data?.find((s) => s.user_id === id)?.display_name ?? '';
  const managerOptions = (managers.data ?? []).filter((p) => p.management_agreements.length).map((p) => ({ value: p.id, label: p.display_name }));

  return (
    <Paper withBorder p="md">
      <Group gap={6} mb="xs"><IconRobot size={18} /><Title order={4}>בוט הצוות (מנהל מערכת)</Title></Group>
      <Text size="sm" c="dimmed" mb="sm">הבוט עונה רק למספרים שברשימה. כל מספר פועל בהרשאות של המשתמש שלו במערכת. "מנהל מקומי" נותן לו את הכפתור "הדירות שלי".</Text>
      <Table withTableBorder mb="sm" fz="sm">
        <Table.Thead><Table.Tr><Table.Th>שם</Table.Th><Table.Th>טלפון</Table.Th><Table.Th>משתמש</Table.Th><Table.Th>מנהל מקומי</Table.Th><Table.Th /></Table.Tr></Table.Thead>
        <Table.Tbody>
          {(members.data ?? []).map((m) => (
            <Table.Tr key={m.phone} style={{ opacity: m.active ? 1 : 0.5 }}>
              <Table.Td>{m.name}</Table.Td><Table.Td dir="ltr">{m.phone}</Table.Td><Table.Td>{staffName(m.user_id)}</Table.Td>
              <Table.Td>{managerOptions.find((x) => x.value === m.party_id)?.label ?? ''}</Table.Td>
              <Table.Td><Button size="compact-xs" variant="subtle" onClick={() => toggle.mutate(m)}>{m.active ? 'השבתה' : 'הפעלה'}</Button></Table.Td>
            </Table.Tr>
          ))}
          {!members.data?.length && <Table.Tr><Table.Td colSpan={5}><Text size="sm" c="dimmed">עוד אין מספרים. הבוט לא עונה לאף אחד.</Text></Table.Td></Table.Tr>}
        </Table.Tbody>
      </Table>
      <Group gap="sm" align="flex-end" wrap="wrap">
        <TextInput label="טלפון" placeholder="050-1234567" value={phone} onChange={(e) => setPhone(e.currentTarget.value)} w={150} dir="ltr" />
        <TextInput label="שם" value={name} onChange={(e) => setName(e.currentTarget.value)} w={150} />
        <Select label="משתמש במערכת" data={(staff.data ?? []).map((s) => ({ value: s.user_id, label: s.display_name }))} value={user} onChange={setUser} searchable w={180} />
        <Select label="מנהל מקומי (לא חובה)" data={managerOptions} value={manager} onChange={setManager} searchable clearable w={200} />
        <Button disabled={!phone.replace(/\D/g, '') || !name.trim() || !user} loading={add.isPending} onClick={() => add.mutate()}>הוספה</Button>
      </Group>
      {add.error && <Text size="xs" c="red" mt={4}>{(add.error as Error).message}</Text>}
      <ApartmentCodes />
    </Paper>
  );
}

// A code per apartment (B17), typed before the text in WhatsApp.
function ApartmentCodes() {
  const qc = useQueryClient();
  const props = useQuery({
    queryKey: ['team-log-apartments'],
    queryFn: async () => must(await supabase.from('properties').select('id, unit_no, short_code, country_code, building:buildings(name, name_he, address, city:cities(name_he)), ownerships(party_id, valid_to, share_pct, party:parties(id, display_name))')) as unknown as
      { id: string; unit_no: string; short_code: string | null; building: { name: string; address: string | null; city: { name_he: string } } }[],
  });
  const [prop, setProp] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const set = useMutation({
    mutationFn: async () => must(await supabase.from('properties').update({ short_code: code.trim().toUpperCase() || null }).eq('id', prop!)),
    onSuccess: () => { setProp(null); setCode(''); qc.invalidateQueries({ queryKey: ['team-log-apartments'] }); qc.invalidateQueries({ queryKey: ['team-log'] }); },
  });
  const withCode = (props.data ?? []).filter((p) => p.short_code).sort((a, b) => a.short_code!.localeCompare(b.short_code!));
  return (
    <Stack gap="xs" mt="md">
      <Text fw={600} size="sm">קודי דירות</Text>
      <Text size="xs" c="dimmed">אות או שתיים ואחריהן מספר (למשל B17). מי שכותב לבוט "B17 נשבר הדוד" נשמר מיד על הדירה.</Text>
      <Group gap="sm" align="flex-end" wrap="wrap">
        <Select label="דירה" searchable w={320} value={prop} onChange={(v) => { setProp(v); setCode(props.data?.find((p) => p.id === v)?.short_code ?? ''); }}
          data={(props.data ?? []).map((p) => ({ value: p.id, label: aptName({ ...p, building: p.building }) }))} />
        <TextInput label="קוד" value={code} onChange={(e) => setCode(e.currentTarget.value)} w={100} dir="ltr" />
        <Button disabled={!prop || !!(code.trim() && !/^([A-Za-z]{1,3}[0-9]{1,4}|[0-9]{1,4}[A-Za-z]?)$/.test(code.trim()))} loading={set.isPending} onClick={() => set.mutate()}>שמירה</Button>
      </Group>
      {set.error && <Text size="xs" c="red">{/duplicate|unique/i.test((set.error as Error).message) ? 'הקוד כבר שייך לדירה אחרת' : (set.error as Error).message}</Text>}
      {!!withCode.length && <Text size="xs">{withCode.map((p) => `${p.short_code} = ${p.building.address || p.building.name} ${p.unit_no}`).join(' · ')}</Text>}
    </Stack>
  );
}

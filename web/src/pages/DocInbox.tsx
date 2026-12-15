import { ActionIcon, Alert, Anchor, Box, Breadcrumbs, Button, Card, Checkbox, Group, Loader, Paper, ScrollArea, Select, SimpleGrid, Stack, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconChevronDown, IconChevronLeft, IconFolder, IconFolderOpen, IconFolderPlus, IconUpload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Preview, usePreviews, type Doc } from '../components/ClientDocuments';
import { DocumentAiButton, SUMMARY_COLUMN } from '../components/DocumentAi';
import { UploadSkips, useUploadSkips } from '../components/UploadSkips';
import { useAccess } from '../lib/access';
import { docTypeFor } from '../lib/driveZip';
import { useFileCategories, useFileGroups } from '../lib/fileCategories';
import { allFolders, makeFolder, type FolderDoc } from '../components/FileFolders';
import { docTypeOptions, isSensitive } from '../lib/fileGroups';

// A client's fixed categories (decision 268); the ones added in Settings come after.
const PARTY_TYPES = [{ value: 'passport', label: 'דרכון' }, { value: 'id_card', label: 'תעודת זהות וספח' }, { value: 'poa', label: 'ייפוי כוח' }, { value: 'yarach_transfer', label: 'העברות מירח' }, { value: 'attachment', label: 'מסמך אחר' }];
import { decide, inboxId, norm, partyDocType, pathUnder, type Target } from '../lib/folderMatch';
import { COUNTRY_HE, isCurrentOwnership, propertyTitle } from '../lib/format';
import { useClients, useProperties } from '../lib/queries';
import { must, supabase } from '../lib/supabase';
import { documentLink } from '../lib/viewer';
import { PROJECT_DOC_TYPES } from './ProjectCard';
import type { Country } from '../lib/types';

// The documents inbox (SPEC decision 218): a country's Drive as it was uploaded, folders and all.
// Folders open; files are previewed and opened in full; a file, several files or a whole folder is
// given to a client or a property whenever someone knows where it belongs, and "everything
// recognised" gives in one go what the names on the paths make sure of. Folders can be added and
// files moved into them. Given files leave the inbox for the card, with the folders from the one
// given down; a file the card already has (same content) is dropped from the inbox instead.

type InboxDoc = Doc & { content_md5: string | null };
const dirOf = (d: InboxDoc) => (d.source?.startsWith('folder:') ? d.source.slice(7).split('/').slice(0, -1).join('/') : '');
const pathOf = (d: InboxDoc) => (d.source?.startsWith('folder:') ? d.source.slice(7) : d.file_name ?? '');
const key = (t: Target) => `${t.kind === 'property' ? 'p' : t.kind === 'project' ? 'j' : 'c'}:${t.id}`;
const fromKey = (k: string): Target => ({ kind: k.startsWith('p:') ? 'property' : k.startsWith('j:') ? 'project' : 'party', id: k.slice(2) });
const under = (dir: string, folder: string) => !folder || dir === folder || dir.startsWith(`${folder}/`);

export function DocInbox() {
  const access = useAccess();
  const qc = useQueryClient();
  const groups = useFileGroups();
  const [params, setParams] = useSearchParams();
  const countries = access.countries.filter((c) => access.canEdit(c));
  const country = (params.get('country') ?? (countries.length === 1 ? countries[0] : null)) as Country | null;
  const skipped = useUploadSkips(country);
  const missing = (skipped.data ?? []).filter((x) => x.reason !== 'same').length;
  const [showSkipped, setShowSkipped] = useState(params.get('skipped') === '1');
  const [folder, setFolder] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState<string | null>(null);
  const [destFolder, setDestFolder] = useState<string>('__keep');
  const [newDest, setNewDest] = useState('');
  const [destCategory, setDestCategory] = useState<string>('__auto');
  const [newFolder, setNewFolder] = useState('');
  const [busy, setBusy] = useState(false);

  const docs = useQuery({
    queryKey: ['doc-inbox', country], enabled: !!country,
    queryFn: async () => {
      const out: InboxDoc[] = [];
      for (let from = 0; ; from += 1000) {
        const page = must(await supabase.from('documents').select(`id, country_code, doc_type, storage_path, sensitive, file_name, uploaded_at, source, content_md5, ${SUMMARY_COLUMN}`)
          .eq('entity_type', 'inbox').eq('country_code', country!).order('source').range(from, from + 999)) as InboxDoc[];
        out.push(...page);
        if (page.length < 1000) break;
      }
      return out;
    },
  });
  const made = useQuery({
    queryKey: ['doc-inbox-folders', country], enabled: !!country,
    queryFn: async () => (must(await supabase.from('doc_folders').select('path').eq('entity_type', 'inbox').eq('country_code', country!)) as { path: string }[]).map((f) => f.path),
  });
  const clients = useClients();
  const properties = useProperties();
  const props = useMemo(() => (properties.data ?? []).filter((p) => p.country_code === country), [properties.data, country]);
  // The country's projects: a file, a folder or a picked set can go to a project's card too (decision 288).
  const projects = useQuery({
    queryKey: ['inbox-projects', country], enabled: !!country,
    // All projects, kept to the country here: a short list, and no filter on the embedded city to go wrong.
    queryFn: async () => (must(await supabase.from('projects').select('id, name, city:cities(name_he, country_code)').order('name')) as unknown as { id: string; name: string; city: { name_he: string; country_code: string } | null }[])
      .filter((j) => j.city?.country_code === country),
  });
  const owners = useMemo(() => new Set(props.flatMap((p) => p.ownerships.filter((o) => isCurrentOwnership(o)).map((o) => o.party.id))), [props]);
  const mine = useMemo(() => (clients.data ?? []).filter((c) => owners.has(c.id)), [clients.data, owners]);
  const matchClients = useMemo(() => mine.map((c) => ({ id: c.id, names: [c.display_name, c.legal_name ?? '', [c.first_name, c.last_name].filter(Boolean).join(' ')] })), [mine]);
  const matchProps = useMemo(() => props.map((p) => ({ id: p.id, building: p.building.name, unit: p.unit_no, owners: p.ownerships.filter((o) => isCurrentOwnership(o)).map((o) => o.party.id) })), [props]);
  const label = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of props) m.set(`p:${p.id}`, `נכס · ${propertyTitle(p)} · ${p.ownerships.filter((o) => isCurrentOwnership(o)).map((o) => o.party.display_name).join(', ')}`);
    for (const c of mine) m.set(`c:${c.id}`, `לקוח · ${c.display_name}`);
    for (const j of projects.data ?? []) m.set(`j:${j.id}`, `פרויקט · ${j.name} · ${j.city?.name_he ?? ''}`);
    return m;
  }, [props, mine, projects.data]);
  const allOptions = useMemo(() => [...label].map(([value, l]) => ({ value, label: l })).sort((a, b) => a.label.localeCompare(b.label, 'he')), [label]);

  const all = docs.data ?? [];
  // Every folder: those of the files and those made by hand.
  const folders = useMemo(() => {
    const s = new Set<string>();
    for (const p of [...all.map(dirOf), ...(made.data ?? [])]) { const parts = p.split('/').filter(Boolean); for (let i = 1; i <= parts.length; i++) s.add(parts.slice(0, i).join('/')); }
    return [...s].sort((a, b) => a.localeCompare(b, 'he', { numeric: true }));
  }, [all, made.data]);
  const countIn = (f: string) => all.filter((d) => under(dirOf(d), f)).length;
  const decision = (dir: string) => decide(dir ? dir.split('/') : [], matchClients, matchProps);
  // What the names make sure of: for each file, its folder's answer, and the highest folder giving it.
  const recognised = useMemo(() => all.map((d) => {
    const dir = dirOf(d);
    const dd = decision(dir);
    if (!dd.target || !dd.sure) return null;
    const parts = dir.split('/');
    let top = dir;
    for (let i = 1; i <= parts.length; i++) { const p = parts.slice(0, i).join('/'); const x = decision(p); if (x.target && key(x.target) === key(dd.target)) { top = p; break; } }
    return { d, target: dd.target, top };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }).filter((x): x is { d: InboxDoc; target: Target; top: string } => !!x), [all, matchClients, matchProps]);

  const here = all.filter((d) => dirOf(d) === folder);
  const previews = usePreviews(here);
  const sub = folders.filter((f) => f.split('/').length === (folder ? folder.split('/').length + 1 : 1) && under(f, folder) && f !== folder);
  const suggestion = decision(folder);
  // Projects of a city named on the path ("אודסה/ארקדיה" → Arcadia, Lucky Land, אודסה), or whose name
  // is a folder there, come first with a star: a project's name is often in Latin letters (decision 288).
  const segs = folder.split('/').filter(Boolean).map(norm);
  const projectHints = (projects.data ?? []).filter((j) => segs.includes(norm(j.name)) || (!!j.city && segs.includes(norm(j.city.name_he))))
    .sort((x, y) => Number(segs.includes(norm(y.name))) - Number(segs.includes(norm(x.name))))
    .map((j): Target => ({ kind: 'project', id: j.id }));
  const chosen = target ? fromKey(target) : suggestion.target;
  // The folders already on the chosen card, and its categories (decision 268).
  const destFolders = useQuery({
    queryKey: ['card-folders', chosen ? key(chosen) : null], enabled: !!chosen && chosen.kind !== 'project',
    queryFn: async () => {
      const kind = chosen!.kind === 'property' ? 'property' : 'party';
      const [ds, fs] = await Promise.all([
        supabase.from('documents').select('id, folder, doc_type').eq('entity_type', kind).eq('entity_id', chosen!.id),
        supabase.from('doc_folders').select('path').eq('entity_type', kind).eq('entity_id', chosen!.id),
      ]);
      return allFolders((ds.data ?? []) as FolderDoc[], ((fs.data ?? []) as { path: string }[]).map((f) => f.path));
    },
  });
  const partyCats = useFileCategories('party');
  const categoryChoices = chosen?.kind === 'property' ? docTypeOptions(groups) : chosen?.kind === 'project' ? PROJECT_DOC_TYPES
    : [...PARTY_TYPES, ...(partyCats.data ?? []).map((c) => ({ value: `cat:${c.id}`, label: c.label }))];

  // Where the files go on the card and their category (decision 268): their own folders (as in
  // the inbox, from the folder given), or under a folder chosen there; a category guessed from the
  // name, or one chosen for all.
  async function give(list: InboxDoc[], to: Target, top: (d: InboxDoc) => string, opts: { folder?: string | null; category?: string | null } = {}) {
    setBusy(true);
    let moved = 0, dropped = 0;
    try {
      const kind = to.kind;
      const held = new Set((must(await supabase.from('documents').select('content_md5').eq('entity_type', kind).eq('entity_id', to.id)) as { content_md5: string | null }[]).map((x) => x.content_md5).filter(Boolean));
      for (const d of list) {
        if (d.content_md5 && held.has(d.content_md5)) { must(await supabase.from('documents').delete().eq('id', d.id)); dropped++; continue; }
        const guessed = docTypeFor(pathOf(d));
        // A project's card has its own categories and no folders (decision 288).
        const docType = opts.category ?? (kind === 'party' ? partyDocType(pathOf(d), guessed) : kind === 'project' ? 'project_other' : guessed);
        const rel = pathUnder(pathOf(d), top(d));
        const own = rel.split('/').slice(0, -1).join('/');
        // Chosen folder: the file keeps the folders it had below the inbox folder shown.
        const below = dirOf(d) === folder ? '' : dirOf(d).startsWith(`${folder}/`) ? dirOf(d).slice(folder.length + 1) : folder ? '' : dirOf(d);
        const place = opts.folder === undefined || opts.folder === null ? own : [opts.folder, below].filter(Boolean).join('/');
        must(await supabase.from('documents').update({ entity_type: kind, entity_id: to.id, doc_type: docType, sensitive: kind === 'property' ? isSensitive(docType, groups) : true,
          source: `folder:${rel}`, folder: kind === 'project' ? null : place.slice(0, 500) || null }).eq('id', d.id));
        if (d.content_md5) held.add(d.content_md5);
        moved++;
      }
      notifications.show({ color: 'teal', message: `שויכו ${moved}${dropped ? `; ${dropped} כבר היו בכרטיס והוסרו מהתיבה` : ''} · ${label.get(key(to)) ?? ''}` });
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally {
      setBusy(false); setPicked(new Set());
      await qc.invalidateQueries({ queryKey: ['doc-inbox'] });
      await qc.invalidateQueries({ queryKey: ['documents'] });
    }
  }
  const giveAllRecognised = () => modals.openConfirmModal({
    title: 'שיוך כל המזוהים', children: <Text size="sm">{recognised.length} קבצים שהשמות בנתיב שלהם מזהים בוודאות לקוח או נכס יעברו לכרטיסים, כל אחד עם התיקיות שלו.</Text>,
    labels: { confirm: 'שיוך', cancel: 'ביטול' },
    onConfirm: async () => {
      const byTarget = new Map<string, { target: Target; items: { d: InboxDoc; top: string }[] }>();
      for (const r of recognised) (byTarget.get(key(r.target)) ?? byTarget.set(key(r.target), { target: r.target, items: [] }).get(key(r.target))!).items.push(r);
      for (const g of byTarget.values()) { const tops = new Map(g.items.map((x) => [x.d.id, x.top])); await give(g.items.map((x) => x.d), g.target, (d) => tops.get(d.id) ?? dirOf(d)); }
    },
  });
  async function addFolder() {
    const name = newFolder.trim().replace(/\//g, '-');
    if (!name) return;
    const r = await supabase.from('doc_folders').insert({ country_code: country, entity_type: 'inbox', entity_id: inboxId(country!), path: folder ? `${folder}/${name}` : name });
    if (r.error) { notifications.show({ color: 'red', message: r.error.message }); return; }
    setNewFolder('');
    await qc.invalidateQueries({ queryKey: ['doc-inbox-folders'] });
  }
  async function moveTo(dest: string) {
    setBusy(true);
    try {
      for (const d of here.filter((x) => picked.has(x.id))) must(await supabase.from('documents').update({ source: `folder:${dest ? `${dest}/` : ''}${d.file_name ?? 'file'}` }).eq('id', d.id));
      setPicked(new Set());
      await qc.invalidateQueries({ queryKey: ['doc-inbox'] });
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
  }
  async function view(d: InboxDoc) {
    await supabase.rpc('log_document_access', { doc: d.id });
    const link = await documentLink(d.storage_path, d.file_name);
    if (link.error) notifications.show({ color: 'red', message: link.error }); else window.open(link.url, '_blank');
  }

  const Tree = ({ parent }: { parent: string }) => (
    <>{folders.filter((f) => f.split('/').length === (parent ? parent.split('/').length + 1 : 1) && under(f, parent) && f !== parent).map((f) => {
      const d = decision(f);
      return (
        <Box key={f} pl={parent ? 14 : 0}>
          <Group gap={4} wrap="nowrap" py={2} style={{ cursor: 'pointer', background: f === folder ? '#e7f5ff' : undefined, borderRadius: 4 }}>
            <ActionIcon size="xs" variant="subtle" color="gray" onClick={() => setOpen((o) => { const n = new Set(o); if (n.has(f)) n.delete(f); else n.add(f); return n; })}>
              {open.has(f) ? <IconChevronDown size={12} /> : <IconChevronLeft size={12} />}</ActionIcon>
            <Group gap={4} wrap="nowrap" onClick={() => { setFolder(f); setPicked(new Set()); setOpen((o) => new Set(o).add(f)); }} style={{ minWidth: 0, flex: 1 }}>
              {open.has(f) ? <IconFolderOpen size={16} color="#f59f00" /> : <IconFolder size={16} color="#f59f00" />}
              <Text size="xs" lineClamp={1} dir="auto">{f.split('/').pop()}</Text>
              <Text size="10px" c="dimmed">{countIn(f)}</Text>
              {d.target && <Tooltip label={`${d.sure ? 'זוהה' : 'ניחוש'}: ${label.get(key(d.target)) ?? ''}`}><Box w={6} h={6} style={{ borderRadius: 3, background: d.sure ? '#2f9e44' : '#f08c00', flexShrink: 0 }} /></Tooltip>}
            </Group>
          </Group>
          {open.has(f) && <Tree parent={f} />}
        </Box>
      );
    })}</>
  );

  return (
    <Stack>
      <Group justify="space-between">
        <Title order={2}>תיבת המסמכים</Title>
        <Group gap="xs">
          <Select w={160} placeholder="מדינה" data={countries.map((c) => ({ value: c, label: COUNTRY_HE[c] }))} value={country} onChange={(x) => { setParams(x ? { country: x } : {}); setFolder(''); }} />
          <Button variant="default" leftSection={<IconUpload size={16} />} component={Link} to="/folders-import">העלאת תיקיות (ZIP)</Button>
        </Group>
      </Group>
      <Text size="sm" c="dimmed">מסמכים שהועלו ועוד לא שויכו. פותחים תיקיות, רואים ופותחים מסמכים, ומשייכים קובץ, כמה קבצים או תיקייה שלמה ללקוח, לנכס או לפרויקט. נקודה ירוקה: השמות בנתיב מזהים בוודאות; כתומה: ניחוש.</Text>
      {!country ? <Text c="dimmed">בוחרים מדינה.</Text> : docs.isLoading ? <Loader size="sm" /> : <>
        <Paper withBorder p="sm">
          <Group justify="space-between">
            <Group gap="md">
              <Text size="sm">{all.length} מסמכים בתיבה · {folders.length} תיקיות</Text>
              {/* What did not go up, with its whole path (decision 245). */}
              {missing > 0 && <Button size="compact-xs" variant={showSkipped ? 'filled' : 'light'} color="orange" onClick={() => setShowSkipped(!showSkipped)}>{showSkipped ? 'הסתרת' : ''} {missing} קבצים שלא עלו</Button>}
            </Group>
            <Button size="xs" color="teal" disabled={!recognised.length || busy} loading={busy} onClick={giveAllRecognised}>שיוך כל המזוהים ({recognised.length})</Button>
          </Group>
        </Paper>
        {showSkipped && <UploadSkips country={country} />}
        <Box style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
          <Paper withBorder p="xs" w={340} style={{ flexShrink: 0 }}>
            <ScrollArea h="65vh">
              <Group gap={4} py={2} style={{ cursor: 'pointer', background: folder === '' ? '#e7f5ff' : undefined }} onClick={() => setFolder('')}>
                <IconFolder size={16} color="#f59f00" /><Text size="xs" fw={600}>{COUNTRY_HE[country]} (הכול)</Text><Text size="10px" c="dimmed">{all.length}</Text>
              </Group>
              <Tree parent="" />
            </ScrollArea>
          </Paper>
          <Stack style={{ flex: 1, minWidth: 0 }} gap="sm">
            <Breadcrumbs separator="›">
              <Anchor size="sm" onClick={() => setFolder('')}>{COUNTRY_HE[country]}</Anchor>
              {folder.split('/').filter(Boolean).map((p, i, a) => <Anchor key={i} size="sm" onClick={() => setFolder(a.slice(0, i + 1).join('/'))}>{p}</Anchor>)}
            </Breadcrumbs>
            <Paper withBorder p="sm">
              <Group align="flex-end" gap="xs">
                <Select style={{ flex: 1 }} label={picked.size ? `שיוך ${picked.size} הקבצים שנבחרו ל…` : `שיוך ${folder ? 'התיקייה' : 'הכול'} (${countIn(folder)} קבצים) ל…`} searchable clearable limit={80}
                  placeholder={suggestion.target ? `${suggestion.sure ? 'זוהה' : 'ניחוש'}: ${label.get(key(suggestion.target)) ?? ''}` : 'לקוח, נכס או פרויקט'}
                  data={[...new Map([...[...suggestion.options, ...projectHints].map((o) => ({ value: key(o), label: `★ ${label.get(key(o)) ?? ''}` })), ...allOptions].map((o) => [o.value, o])).values()]}
                  value={target ?? (suggestion.target ? key(suggestion.target) : null)} onChange={setTarget} />
                <Button disabled={busy || !chosen || (destFolder === '__new' && !newDest.trim())} loading={busy}
                  onClick={async () => { const to = chosen!; const list = picked.size ? here.filter((d) => picked.has(d.id)) : all.filter((d) => under(dirOf(d), folder));
                    const f = destFolder === '__keep' ? null : destFolder === '__top' ? '' : destFolder === '__new' ? newDest.trim().replace(/^\/+|\/+$/g, '') : destFolder;
                    if (destFolder === '__new' && f && to.kind !== 'project') await makeFolder(to.kind === 'property' ? 'property' : 'party', to.id, to.kind === 'property' ? country : null, f).catch(() => undefined);
                    await give(list, to, () => folder, { folder: f, category: destCategory === '__auto' ? null : destCategory });
                    setTarget(null); setDestFolder('__keep'); setNewDest(''); setDestCategory('__auto'); }}>שיוך</Button>
              </Group>
              {chosen && (
                <Group align="flex-end" gap="xs" mt="xs">
                  {chosen.kind !== 'project' && <Select size="xs" w={260} label="לאיזו תיקייה אצלו" allowDeselect={false} value={destFolder} onChange={(v) => v && setDestFolder(v)} searchable
                    data={[{ value: '__keep', label: 'כמו כאן (התיקיות המקוריות)' }, { value: '__top', label: 'ראשי (בלי תיקייה)' },
                      ...(destFolders.data ?? []).map((f) => ({ value: f, label: f.replace(/\//g, ' › ') })), { value: '__new', label: '+ תיקייה חדשה…' }]} />}
                  {chosen.kind !== 'project' && destFolder === '__new' && <TextInput size="xs" w={220} placeholder="למשל: רכישה/חוזים" value={newDest} onChange={(e) => setNewDest(e.currentTarget.value)} />}
                  <Select size="xs" w={240} label="קטגוריה" allowDeselect={false} value={destCategory} onChange={(v) => v && setDestCategory(v)} searchable
                    data={[{ value: '__auto', label: chosen.kind === 'project' ? 'אוטומטי (מסמך אחר)' : 'אוטומטי (לפי שם הקובץ)' }, ...categoryChoices]} />
                </Group>
              )}
              <Group align="flex-end" gap="xs" mt="xs">
                <TextInput size="xs" placeholder="שם תיקייה חדשה" value={newFolder} onChange={(e) => setNewFolder(e.currentTarget.value)} w={220} />
                <Button size="xs" variant="light" leftSection={<IconFolderPlus size={14} />} onClick={addFolder} disabled={!newFolder.trim()}>הוספת תיקייה כאן</Button>
                {picked.size > 0 && <Select size="xs" w={260} placeholder={`העברת ${picked.size} הנבחרים לתיקייה…`} searchable data={[{ value: '/', label: '(ראשי)' }, ...folders.map((f) => ({ value: f, label: f }))]}
                  value={null} onChange={(v) => v && moveTo(v === '/' ? '' : v)} />}
              </Group>
            </Paper>
            {sub.length > 0 && <Group gap="xs">{sub.map((f) => (
              <Button key={f} size="xs" variant="default" leftSection={<IconFolder size={14} color="#f59f00" />} onClick={() => { setFolder(f); setOpen((o) => new Set(o).add(f)); }}>
                {f.split('/').pop()} <Text span size="10px" c="dimmed" ml={4}>{countIn(f)}</Text></Button>
            ))}</Group>}
            {!here.length ? <Text size="sm" c="dimmed">אין קבצים ישירות בתיקייה הזו{sub.length ? '; פותחים את התיקיות שלמעלה' : ''}.</Text> : (
              <SimpleGrid cols={{ base: 2, sm: 3, md: 4, lg: 5 }} spacing="sm">
                {here.map((d) => (
                  <Card key={d.id} withBorder padding={6} radius="md" style={{ outline: picked.has(d.id) ? '2px solid #228be6' : undefined }}>
                    <Card.Section style={{ cursor: 'pointer' }} onClick={() => view(d)} title="פתיחה לתצוגה מלאה"><Preview d={d} url={previews?.get(d.storage_path)} /></Card.Section>
                    <Group gap={4} mt={6} wrap="nowrap">
                      <Checkbox size="xs" checked={picked.has(d.id)} onChange={(e) => { const on = e.currentTarget.checked; setPicked((p) => { const n = new Set(p); if (on) n.add(d.id); else n.delete(d.id); return n; }); }} />
                      <Text size="xs" lineClamp={2} dir="auto" style={{ cursor: 'pointer', flex: 1 }} onClick={() => view(d)}>{d.file_name}</Text>
                    </Group>
                    <Box mt={4}><DocumentAiButton doc={d} small /></Box>
                  </Card>
                ))}
              </SimpleGrid>
            )}
            {here.length > 0 && <Group gap="xs"><Button size="compact-xs" variant="subtle" onClick={() => setPicked(new Set(here.map((d) => d.id)))}>בחירת כל הקבצים כאן</Button>
              {picked.size > 0 && <Button size="compact-xs" variant="subtle" color="gray" onClick={() => setPicked(new Set())}>ניקוי הבחירה</Button>}</Group>}
          </Stack>
        </Box>
        {!all.length && <Alert color="blue">התיבה ריקה. <Anchor component={Link} to="/folders-import">העלאת תיקיות של מדינה</Anchor>.</Alert>}
      </>}
    </Stack>
  );
}

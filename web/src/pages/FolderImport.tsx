import { Alert, Badge, Button, FileInput, Group, Paper, Progress, Select, Stack, Switch, Table, Text, Title } from '@mantine/core';
import { IconFileZip } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useAccess } from '../lib/access';
import { docTypeFor, pathKey, skipReason } from '../lib/driveZip';
import { useFileGroups } from '../lib/fileCategories';
import { isSensitive } from '../lib/fileGroups';
import { decide, folderList, partyDocType, type Decision, type Target } from '../lib/folderMatch';
import { COUNTRY_HE, isCurrentOwnership, propertyTitle } from '../lib/format';
import { useClients, useProperties } from '../lib/queries';
import { supabase } from '../lib/supabase';
import type { Country } from '../lib/types';

// A country's Drive as ZIP files, into the cards of its clients and properties (SPEC decision 217).
// The ZIPs are read lazily (a file is unpacked only when it is uploaded), every folder is matched
// by the names on its path, and the folders the system is not sure of are decided here, once per
// folder: a choice applies to the folder and everything under it. A file already on the card
// (same content) is not uploaded again; bank details, passwords and cards never are.

type Entry = { path: string; size: number; read: () => Promise<Blob> };
type Choice = string;   // 'p:<id>' | 'c:<id>' | 'skip' | '' (the system's)
const key = (t: Target) => `${t.kind === 'property' ? 'p' : 'c'}:${t.id}`;
const fromKey = (k: string): Target | null => (k.startsWith('p:') ? { kind: 'property', id: k.slice(2) } : k.startsWith('c:') ? { kind: 'party', id: k.slice(2) } : null);
const safeName = (s: string) => s.normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(-100);
const MIME: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };

async function md5(b: Blob): Promise<string> {
  const { default: SparkMD5 } = await import('spark-md5');
  return SparkMD5.ArrayBuffer.hash(await b.arrayBuffer());
}

export function FolderImport() {
  const access = useAccess();
  const qc = useQueryClient();
  const groups = useFileGroups();
  const clients = useClients();
  const properties = useProperties();
  const countries = access.countries.filter((c) => access.canEdit(c));
  const [country, setCountry] = useState<Country | null>(countries.length === 1 ? countries[0] : null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [reading, setReading] = useState(false);
  const [choice, setChoice] = useState<Record<string, Choice>>({});
  const [onlyOpen, setOnlyOpen] = useState(true);
  const [progress, setProgress] = useState<{ done: number; total: number; added: number; same: number; failed: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The country's clients and apartments, as the matching needs them.
  const props = useMemo(() => (properties.data ?? []).filter((p) => p.country_code === country), [properties.data, country]);
  const mine = useMemo(() => {
    const owners = new Set(props.flatMap((p) => p.ownerships.filter((o) => isCurrentOwnership(o)).map((o) => o.party.id)));
    return (clients.data ?? []).filter((c) => owners.has(c.id));
  }, [clients.data, props]);
  const matchClients = useMemo(() => mine.map((c) => ({ id: c.id, names: [c.display_name, c.legal_name ?? '', [c.first_name, c.last_name].filter(Boolean).join(' ')] })), [mine]);
  const matchProps = useMemo(() => props.map((p) => ({ id: p.id, building: p.building.name, unit: p.unit_no, owners: p.ownerships.filter((o) => isCurrentOwnership(o)).map((o) => o.party.id) })), [props]);
  const label = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of props) m.set(`p:${p.id}`, `נכס · ${propertyTitle(p)} · ${p.ownerships.filter((o) => isCurrentOwnership(o)).map((o) => o.party.display_name).join(', ')}`);
    for (const c of mine) m.set(`c:${c.id}`, `לקוח · ${c.display_name}`);
    return m;
  }, [props, mine]);
  const allOptions = useMemo(() => [...label].map(([value, l]) => ({ value, label: l })).sort((a, b) => a.label.localeCompare(b.label, 'he')), [label]);

  async function read(files: File[]) {
    setEntries([]); setChoice({}); setProgress(null); setError(null);
    if (!files.length) return;
    setReading(true);
    try {
      const { ZipReader, BlobReader, BlobWriter } = await import('@zip.js/zip.js');
      const all: Entry[] = [];
      for (const f of files) {
        const zr = new ZipReader(new BlobReader(f));
        for (const e of await zr.getEntries()) {
          if (e.directory || !e.getData) continue;
          all.push({ path: e.filename, size: e.uncompressedSize, read: () => e.getData!(new BlobWriter()) });
        }
      }
      // One root folder for everything ("יון/…"): it is the country, not a level of its own.
      const roots = new Set(all.map((e) => e.path.split('/')[0]));
      const strip = roots.size === 1 && all.every((e) => e.path.includes('/'));
      setEntries(all.map((e) => ({ ...e, path: strip ? e.path.split('/').slice(1).join('/') : e.path })).filter((e) => e.path));
    } catch (e) { setError(`קריאת ה-ZIP נכשלה: ${(e as Error).message}`); } finally { setReading(false); }
  }

  const folders = useMemo(() => folderList(entries.map((e) => e.path)), [entries]);
  const auto = useMemo(() => new Map<string, Decision>(folders.map((f) => [f.path, decide(f.path.split('/'), matchClients, matchProps)])), [folders, matchClients, matchProps]);
  // A file's place: the nearest folder (itself first) with a choice, else the system's answer for its folder.
  const placeOf = (dir: string): { target: Target | null; skip: boolean; mine: boolean } => {
    const parts = dir ? dir.split('/') : [];
    for (let i = parts.length; i >= 1; i--) {
      const c = choice[parts.slice(0, i).join('/')];
      if (c === 'skip') return { target: null, skip: true, mine: true };
      if (c) return { target: fromKey(c), skip: false, mine: true };
    }
    return { target: dir ? auto.get(dir)?.target ?? null : null, skip: false, mine: false };
  };
  const files = useMemo(() => entries.map((e) => {
    const dir = e.path.split('/').slice(0, -1).join('/');
    return { ...e, dir, why: skipReason({ path: e.path, size: e.size }), place: placeOf(dir) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [entries, choice, auto]);
  const ready = files.filter((f) => !f.why && !f.place.skip && f.place.target);
  const open = files.filter((f) => !f.why && !f.place.skip && !f.place.target);
  // A folder needs a decision when files under it have no place, or the system only guessed.
  const needs = (path: string) => {
    const a = auto.get(path)!;
    const p = placeOf(path);
    return !p.mine && !p.skip && (!a.target || !a.sure);
  };

  async function upload() {
    const todo = ready;
    const state = { done: 0, total: todo.length, added: 0, same: 0, failed: [] as string[] };
    setProgress({ ...state });
    // What each card already holds: content fingerprints of its files (eTag is the MD5 of a file).
    const held = new Map<string, Set<string>>();
    const heldOn = async (prefix: string) => {
      if (held.has(prefix)) return held.get(prefix)!;
      const set = new Set<string>();
      for (let offset = 0; ; offset += 1000) {
        const { data } = await supabase.storage.from('documents').list(prefix, { limit: 1000, offset });
        for (const o of data ?? []) { const m = o.metadata as { eTag?: string; size?: number } | null; if (m?.eTag) set.add(`${m.eTag.replace(/"/g, '')}:${m.size}`); }
        if (!data || data.length < 1000) break;
      }
      held.set(prefix, set);
      return set;
    };
    for (const f of todo) {
      try {
        const t = f.place.target!;
        const kind = t.kind === 'property' ? 'property' : 'party';
        const prefix = `${country}/${kind}/${t.id}`;
        const blob = await f.read();
        const sig = `${await md5(blob)}:${blob.size}`;
        const set = await heldOn(prefix);
        if (set.has(sig)) { state.same++; continue; }
        const name = f.path.split('/').pop()!;
        const guessed = docTypeFor(f.path);
        const docType = kind === 'party' ? partyDocType(f.path, guessed) : guessed;
        const path = `${prefix}/f_${pathKey(f.path)}_${safeName(name)}`;
        const id = crypto.randomUUID();
        const row = await supabase.from('documents').insert({ id, entity_type: kind, entity_id: t.id, country_code: country, doc_type: docType,
          storage_path: path, sensitive: kind === 'party' ? true : isSensitive(docType, groups), file_name: name, source: `folder:${f.path}`.slice(0, 500) });
        if (row.error?.code === '23505') { state.same++; continue; }
        if (row.error) throw new Error(row.error.message);
        const ext = name.split('.').pop()?.toLowerCase() ?? '';
        const up = await supabase.storage.from('documents').upload(path, blob, { upsert: true, contentType: MIME[ext] });
        if (up.error) { await supabase.from('documents').delete().eq('id', id); throw new Error(up.error.message); }
        set.add(sig);
        state.added++;
      } catch (e) { state.failed.push(`${f.path}: ${(e as Error).message}`); } finally { state.done++; setProgress({ ...state }); }
    }
    await qc.invalidateQueries({ queryKey: ['documents'] });
  }

  const shown = folders.filter((f) => !onlyOpen || needs(f.path));
  const badge = (path: string) => {
    const p = placeOf(path), a = auto.get(path)!;
    if (p.skip) return <Badge size="xs" color="gray">דילוג</Badge>;
    if (p.mine) return <Badge size="xs" color="blue">נבחר</Badge>;
    return a.target ? <Badge size="xs" color={a.sure ? 'teal' : 'orange'}>{a.sure ? 'זוהה' : 'ניחוש'}</Badge> : <Badge size="xs" color="red">לבחור</Badge>;
  };
  return (
    <Stack>
      <Title order={2}>ייבוא תיקיות מהדרייב (ZIP)</Title>
      <Text size="sm" c="dimmed">מורידים מהדרייב את התיקייה של מדינה (אפשר כמה קבצי ZIP), והמערכת משייכת כל תיקייה ללקוח או לנכס לפי השמות בנתיב. על מה שלא בטוח, מחליטים כאן פעם אחת לתיקייה, וזה חל גם על כל מה שבתוכה. קובץ שכבר נמצא בכרטיס לא עולה שוב.</Text>
      <Group align="flex-end">
        <Select label="מדינה" w={180} data={countries.map((c) => ({ value: c, label: COUNTRY_HE[c] }))} value={country} onChange={(x) => setCountry(x as Country)} />
        <FileInput label="קבצי ZIP" multiple accept=".zip,application/zip" leftSection={<IconFileZip size={16} />} placeholder="בחירת קבצים" w={360} onChange={read} disabled={!country} clearable />
        {reading && <Text size="sm">קורא את רשימת הקבצים…</Text>}
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      {entries.length > 0 && <>
        <Paper withBorder p="sm">
          <Group gap="lg">
            <Text size="sm">{entries.length} קבצים · {folders.length} תיקיות</Text>
            <Text size="sm" c="teal">ייעלו: {ready.length}</Text>
            <Text size="sm" c="red">בלי מקום: {open.length}</Text>
            <Text size="sm" c="dimmed">דילוג: {files.filter((f) => f.place.skip).length} · לא מועלים (בנק/סיסמאות/מערכת): {files.filter((f) => f.why).length}</Text>
            <Switch label="רק תיקיות שצריכות החלטה" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.currentTarget.checked)} />
          </Group>
        </Paper>
        <Table.ScrollContainer minWidth={900}>
          <Table verticalSpacing={4} fz="sm">
            <Table.Tbody>{shown.map((f) => {
              const a = auto.get(f.path)!;
              const opts = [{ value: 'skip', label: 'דילוג: לא להעלות' }, ...a.options.map((o) => ({ value: key(o), label: `★ ${label.get(key(o)) ?? key(o)}` })), ...allOptions];
              const p = placeOf(f.path);
              return (
                <Table.Tr key={f.path}>
                  <Table.Td style={{ paddingInlineStart: 8 + f.depth * 18 }}>
                    <Text size="sm" dir="auto">📁 {f.path.split('/').pop()}</Text>
                    <Text size="10px" c="dimmed">{f.total} קבצים · {a.why}{!p.mine && a.target ? ` · ${label.get(key(a.target)) ?? ''}` : ''}</Text>
                  </Table.Td>
                  <Table.Td w={70}>{badge(f.path)}</Table.Td>
                  <Table.Td w={420}>
                    <Select size="xs" searchable clearable placeholder={a.target ? `${a.sure ? 'זוהה' : 'ניחוש'}: ${label.get(key(a.target)) ?? ''}` : 'לבחור לקוח, נכס או דילוג'}
                      data={[...new Map(opts.map((o) => [o.value, o])).values()]} value={choice[f.path] ?? null}
                      onChange={(v) => setChoice((c) => { const n = { ...c }; if (v) n[f.path] = v; else delete n[f.path]; return n; })} limit={80} />
                  </Table.Td>
                </Table.Tr>
              );
            })}</Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        {!shown.length && <Text c="dimmed" size="sm">אין תיקיות שצריכות החלטה.</Text>}
        {progress && <Paper withBorder p="sm">
          <Progress value={(progress.done / Math.max(1, progress.total)) * 100} mb={6} />
          <Text size="sm">{progress.done}/{progress.total} · נוספו {progress.added} · כבר היו בכרטיס {progress.same}{progress.failed.length ? ` · נכשלו ${progress.failed.length}` : ''}</Text>
          {progress.failed.slice(0, 20).map((x) => <Text key={x} size="xs" c="red">{x}</Text>)}
        </Paper>}
        <Group justify="flex-end">
          <Text size="sm" c="dimmed">{open.length ? `${open.length} קבצים בלי מקום לא יעלו (אפשר להעלות אחר כך).` : ''}</Text>
          <Button onClick={upload} disabled={!ready.length || (!!progress && progress.done < progress.total)}>העלאת {ready.length} קבצים</Button>
        </Group>
      </>}
    </Stack>
  );
}

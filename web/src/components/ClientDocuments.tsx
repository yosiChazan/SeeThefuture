import { Alert, Badge, Button, Card, Checkbox, FileInput, Group, Image, Modal, Paper, ScrollArea, SegmentedControl, Select, SimpleGrid, Stack, Table, Text, Title } from '@mantine/core';
import { IconFileText, IconFileZip, IconFolder, IconId, IconUpload } from '@tabler/icons-react';
import { docTypeFor, pathKey, skipReason } from '../lib/driveZip';
import { useFileCategories } from '../lib/fileCategories';
import { allFolders, FolderView, makeFolder, MarkBox, MarkedActions, toClassify, ToClassifyBadge, useCardFolders } from './FileFolders';
import { IdFromScans } from './IdFromScans';
import { useIdentity } from '../lib/queries';
import { useEffect, useRef, useState } from 'react';
import { notifications } from '@mantine/notifications';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccess } from '../lib/access';
import { COUNTRY_HE, date } from '../lib/format';
import { must, supabase } from '../lib/supabase';
import { documentLink } from '../lib/viewer';
import { isSheet, SheetPreview } from './SheetPreview';
import { DocumentAiButton, SUMMARY_COLUMN, type SummaryRef } from './DocumentAi';
import type { Country } from '../lib/types';
import { QueryState } from './common';

export interface Doc { id: string; country_code: Country; doc_type: string; storage_path: string; sensitive: boolean; file_name: string | null; uploaded_at: string; source?: string | null; folder?: string | null; summary?: SummaryRef }

// Two groups (SPEC decision 64): passports (and ID cards), and everything else.
const PASSPORT_TYPES = ['passport', 'id_card'];
const isPassport = (d: Doc) => PASSPORT_TYPES.includes(d.doc_type);
const DOC_TYPE_HE: Record<string, string> = {
  id_card: 'תעודת זהות וספח', passport: 'דרכון', poa: 'ייפוי כוח', attachment: 'מסמך אחר', yarach_transfer: 'העברות מירח',
};

// The type of each document can be changed in place (SPEC decision 69): a scan that is
// really a passport or an ID card is marked as one, and moves to the passports group.
const TYPE_OPTIONS = [
  { value: 'passport', label: 'דרכון' }, { value: 'id_card', label: 'תעודת זהות וספח' },
  { value: 'poa', label: 'ייפוי כוח' }, { value: 'attachment', label: 'מסמך אחר' }, { value: 'yarach_transfer', label: 'העברות מירח' },
];

const isImage = (d: Doc) => /\.(jpe?g|png|webp|gif)$/i.test(d.file_name ?? d.storage_path);
const isPdf = (d: Doc) => /\.pdf$/i.test(d.file_name ?? d.storage_path);

// Previews (SPEC decision 126): a picture or the first page of a PDF, so the office sees
// which file it is without opening it. They are shown only to who may see the document
// (row-level security) and come straight from our storage, never through an outside
// viewer; showing them is logged as a view of each document, once per opening of the card.
export function usePreviews(docs: Doc[]) {
  const shown = docs.filter((d) => isImage(d) || isPdf(d));
  const paths = shown.map((d) => d.storage_path);
  const logged = useRef(new Set<string>());
  const q = useQuery({
    queryKey: ['doc-previews', paths], enabled: paths.length > 0, staleTime: 50 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.storage.from('documents').createSignedUrls(paths, 3600);
      if (error) throw error;
      // A PDF is shown from a local copy marked as PDF, so a file stored without its type
      // previews instead of downloading.
      return new Map(await Promise.all((data ?? []).map(async (x): Promise<[string, string]> => {
        const path = x.path ?? '', url = x.signedUrl ?? '';
        if (!url || !/\.pdf$/i.test(path)) return [path, url];
        try {
          const blob = await (await fetch(url)).blob();
          return [path, URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))];
        } catch { return [path, '']; }
      })));
    },
  });
  useEffect(() => {
    if (!q.data) return;
    for (const d of shown) if (!logged.current.has(d.id)) { logged.current.add(d.id); supabase.rpc('log_document_access', { doc: d.id }).then(() => undefined); }
  }, [q.data]);
  return q.data;
}

export function Preview({ d, url }: { d: Doc; url?: string }) {
  const h = 150;
  if (url && isImage(d)) return <Image src={url} h={h} fit="cover" alt={d.file_name ?? ''} loading="lazy" />;
  if (url && isPdf(d)) return <iframe src={`${url}#toolbar=0&navpanes=0&scrollbar=0&view=FitH`} loading="lazy" title={d.file_name ?? ''} style={{ width: '100%', height: h, border: 0, pointerEvents: 'none', background: '#fff' }} />;
  return <Stack h={h} align="center" justify="center" bg="gray.0"><IconFileText size={36} color="var(--mantine-color-gray-5)" /></Stack>;
}

function DocGrid({ docs, previews, canChange, onOpen, onType, options = TYPE_OPTIONS, picked, onToggle }: { docs: Doc[]; previews?: Map<string, string>; canChange: (d: Doc) => boolean; onOpen: (d: Doc) => void; onType: (d: Doc, type: string) => void;
  options?: { value: string; label: string }[]; picked?: Set<string>; onToggle?: (id: string) => void }) {
  if (!docs.length) return <Text c="dimmed" size="sm">אין</Text>;
  return (
    <SimpleGrid cols={{ base: 2, sm: 3, md: 4, lg: 5 }} spacing="sm">
      {docs.map((d) => (
        <Card key={d.id} withBorder padding={6} radius="md" style={{ outline: picked?.has(d.id) ? '2px solid var(--mantine-color-blue-5)' : undefined }}>
          {onToggle && canChange(d) && <MarkBox on={!!picked?.has(d.id)} onToggle={() => onToggle(d.id)} />}
          <Card.Section style={{ cursor: 'pointer' }} onClick={() => onOpen(d)} title="פתיחה">
            <Preview d={d} url={previews?.get(d.storage_path)} />
          </Card.Section>
          <Text size="xs" mt={6} lineClamp={1} dir="auto" style={{ cursor: 'pointer' }} onClick={() => onOpen(d)}>{d.file_name ?? d.storage_path.split('/').pop()}</Text>
          {d.folder && <Text size="10px" c="dimmed" lineClamp={1} dir="auto">📁 {d.folder.split('/').join(' / ')}</Text>}
          {toClassify(d) && <ToClassifyBadge />}
          {canChange(d) ? (
            <Select size="xs" mt={4} allowDeselect={false} aria-label="סוג המסמך" value={d.doc_type}
              data={options.some((o) => o.value === d.doc_type) ? options : [...options, { value: d.doc_type, label: DOC_TYPE_HE[d.doc_type] ?? d.doc_type }]}
              onChange={(v) => v && v !== d.doc_type && onType(d, v)} />
          ) : <Badge size="xs" mt={4} variant="light">{options.find((o) => o.value === d.doc_type)?.label ?? DOC_TYPE_HE[d.doc_type] ?? d.doc_type}</Badge>}
          <Group justify="space-between" mt={4} gap={4}>
            <Text size="xs" c="dimmed">{COUNTRY_HE[d.country_code]}</Text>
            <Group gap={2} wrap="nowrap"><Text size="xs" c="dimmed">{date(d.uploaded_at.slice(0, 10))}</Text><DocumentAiButton doc={d} compact /></Group>
          </Group>
        </Card>
      ))}
    </SimpleGrid>
  );
}

const UPLOAD_TYPES = TYPE_OPTIONS;
// A person's document type from its folder and name (decision 216).
const partyType = (path: string) => /(ת["״]?ז|תעודת זהות|ספח|id card|\bid\b)/i.test(path) ? 'id_card' : ({ passport: 'passport', poa: 'poa' } as Record<string, string>)[docTypeFor(path)] ?? 'attachment';
const safeName = (name: string) => name.normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(-120);

// Adds documents to a person (SPEC decision 65). Every document is sensitive (decision 64),
// so only staff with the country's sensitive-documents flag can add one. The row is
// written first, so a file never sits in storage without a row that guards it.
function UploadDocuments({ partyId, countries, onClose }: { partyId: string; countries: Country[]; onClose: () => void }) {
  const access = useAccess();
  const qc = useQueryClient();
  const editable = (['UA', 'RO', 'GE', 'GR'] as Country[]).filter((c) => access.canEdit(c));
  const [country, setCountry] = useState<Country | null>(countries.find((c) => editable.includes(c)) ?? (editable.length === 1 ? editable[0] : null));
  const [type, setType] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  // A folder with its subfolders, or a ZIP of one (decision 216): each file keeps where it was,
  // and its type is guessed from the folder and file names ("דרכונים/…" → passport).
  const [mode, setMode] = useState<'files' | 'folder'>('files');
  const [tree, setTree] = useState<{ path: string; file: Blob; type: string; skip: string | null; on: boolean }[]>([]);
  const [done, setDone] = useState<{ added: number; existed: number } | null>(null);
  const take = (items: { path: string; file: Blob }[]) => {
    // Under one root folder: that folder is the client's, not part of the structure.
    const parts = items.map((x) => x.path.split('/').filter(Boolean));
    const strip = new Set(parts.map((p) => p[0])).size === 1 && parts.every((p) => p.length > 1) ? 1 : 0;
    setTree(items.map((x, i) => {
      const path = parts[i].slice(strip).join('/');
      const skip = skipReason({ path: x.path, size: x.file.size });
      return { path, file: x.file, type: partyType(path), skip, on: !skip };
    }).sort((a, b) => a.path.localeCompare(b.path, 'he')));
    setDone(null);
  };
  async function readZip(f: File | null) {
    if (!f) return;
    const { unzipSync } = await import('fflate');
    const all = unzipSync(new Uint8Array(await f.arrayBuffer()));
    take(Object.entries(all).filter(([k]) => !k.endsWith('/')).map(([path, b]) => ({ path, file: new Blob([b as Uint8Array<ArrayBuffer>]) })));
  }
  async function saveTree() {
    if (!country) return;
    setBusy(true); setError(null);
    const state = { added: 0, existed: 0 };
    try {
      for (const x of tree.filter((t) => t.on)) {
        const name = x.path.split('/').pop()!;
        const path = `${country}/party/${partyId}/f_${pathKey(x.path)}_${safeName(name)}`;
        const id = crypto.randomUUID();
        const row = await supabase.from('documents').insert({ id, entity_type: 'party', entity_id: partyId, country_code: country, doc_type: x.type,
          storage_path: path, sensitive: true, file_name: name, source: `folder:${x.path}`.slice(0, 500), folder: x.path.split('/').slice(0, -1).join('/') || null });
        if (row.error?.code === '23505') { state.existed++; continue; }
        if (row.error) throw new Error(row.error.code === '42501' ? `אין לך הרשאה להוסיף מסמכים רגישים ב${COUNTRY_HE[country]}` : row.error.message);
        const ext = name.split('.').pop()?.toLowerCase() ?? '';
        const up = await supabase.storage.from('documents').upload(path, x.file, { upsert: true, contentType: ext === 'pdf' ? 'application/pdf' : /^(jpe?g|png|webp|gif)$/.test(ext) ? `image/${ext === 'jpg' ? 'jpeg' : ext}` : undefined });
        if (up.error) { await supabase.from('documents').delete().eq('id', id); throw new Error(`${x.path}: ${up.error.message}`); }
        state.added++;
        setDone({ ...state });
      }
      setDone({ ...state });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); await qc.invalidateQueries({ queryKey: ['documents', partyId] }); }
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  async function save() {
    if (!country || !type || !files.length) return;
    setBusy(true); setError(null);
    let failed = false;
    for (const f of files) {
      const id = crypto.randomUUID();
      const path = `${country}/party/${partyId}/${id}_${safeName(f.name)}`;
      const row = await supabase.from('documents').insert({
        id, entity_type: 'party', entity_id: partyId, country_code: country, doc_type: type,
        storage_path: path, sensitive: true, file_name: f.name, source: 'upload',
      });
      if (row.error) {
        failed = true;
        setError(row.error.code === '42501' ? `אין לך הרשאה להוסיף מסמכים רגישים ב${COUNTRY_HE[country]}. מנהל המערכת נותן אותה` : row.error.message);
        break;
      }
      const up = await supabase.storage.from('documents').upload(path, f, { contentType: f.type || undefined });
      if (up.error) {
        await supabase.from('documents').delete().eq('id', id);
        failed = true;
        setError(`${f.name}: ${up.error.message}`);
        break;
      }
    }
    await qc.invalidateQueries({ queryKey: ['documents', partyId] });
    setBusy(false);
    if (!failed) onClose();
  }

  return (
    <Modal opened onClose={onClose} title="הוספת מסמכים" size={mode === 'folder' ? 'xl' : 'md'}>
      <Stack>
        <SegmentedControl value={mode} onChange={(x) => setMode(x as typeof mode)} data={[{ value: 'files', label: 'קבצים' }, { value: 'folder', label: 'תיקייה עם תתי-תיקיות / ZIP' }]} />
        {mode === 'folder' ? <>
          <Group gap="xs">
            <Button size="xs" variant="light" leftSection={<IconFolder size={14} />} onClick={() => folderInput.current?.click()}>בחירת תיקייה</Button>
            <input ref={folderInput} type="file" hidden multiple {...({ webkitdirectory: '' } as Record<string, string>)}
              onChange={(e) => take([...(e.currentTarget.files ?? [])].map((f) => ({ path: (f as File & { webkitRelativePath: string }).webkitRelativePath || f.name, file: f })))} />
            <FileInput size="xs" w={200} accept=".zip,application/zip" placeholder="או קובץ ZIP" onChange={readZip} clearable leftSection={<IconFileZip size={14} />} />
          </Group>
          <Select label="מדינה" required data={editable.map((c) => ({ value: c, label: COUNTRY_HE[c] }))} value={country} onChange={(x) => setCountry(x as Country)} />
          {tree.length > 0 && <>
            <Text size="xs" c="dimmed">{tree.filter((t) => t.on).length} מתוך {tree.length} קבצים יועלו, כל אחד עם התיקייה שלו. סוג המסמך נקבע לפי שם התיקייה והקובץ, ואפשר לשנות.</Text>
            <ScrollArea.Autosize mah={320}>
              <Table fz="xs" verticalSpacing={2}>
                <Table.Tbody>{tree.map((t, i) => (
                  <Table.Tr key={t.path} opacity={t.on ? 1 : 0.5}>
                    <Table.Td w={30}><Checkbox size="xs" checked={t.on} disabled={!!t.skip} onChange={(e) => { const on = e.currentTarget.checked; setTree((x) => x.map((y, j) => (j === i ? { ...y, on } : y))); }} /></Table.Td>
                    <Table.Td dir="auto">{t.path}{t.skip && <Text size="10px" c="red">לא מועלה: {t.skip}</Text>}</Table.Td>
                    <Table.Td w={150}><Select size="xs" data={UPLOAD_TYPES} value={t.type} allowDeselect={false} onChange={(v) => v && setTree((x) => x.map((y, j) => (j === i ? { ...y, type: v } : y)))} /></Table.Td>
                  </Table.Tr>
                ))}</Table.Tbody>
              </Table>
            </ScrollArea.Autosize>
          </>}
          {done && <Alert color="teal">הועלו {done.added}{done.existed ? `, ${done.existed} כבר היו` : ''}</Alert>}
          {error && <Alert color="red">{error}</Alert>}
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>{done ? 'סגירה' : 'ביטול'}</Button>
            <Button onClick={saveTree} loading={busy} disabled={!country || !tree.some((t) => t.on)}>העלאה</Button>
          </Group>
        </> : <>
        <Select label="סוג המסמך" required data={UPLOAD_TYPES} value={type} onChange={setType} />
        <Select label="מדינה" required description="מי שרואה את המדינה הזו, עם הרשאה למסמכים רגישים, יראה את המסמך"
          data={editable.map((c) => ({ value: c, label: COUNTRY_HE[c] }))} value={country} onChange={(x) => setCountry(x as Country)} />
        <FileInput label="קבצים" required multiple accept="image/*,application/pdf" value={files} onChange={setFiles}
          leftSection={<IconUpload size={16} />} placeholder="אפשר לבחור כמה קבצים" clearable />
        {error && <Alert color="red">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>ביטול</Button>
          <Button onClick={save} loading={busy} disabled={!country || !type || !files.length}>הוספה</Button>
        </Group>
        </>}
      </Stack>
    </Modal>
  );
}

// A person's documents. Row-level security shows sensitive ones only to staff with the
// country's sensitive-documents flag; every opening is logged.
export function ClientDocuments({ partyId, countries = [] }: { partyId: string; countries?: Country[] }) {
  const access = useAccess();
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [view, setView] = useState<'folders' | 'types'>('types');   // decisions 216, 268
  const [here, setHere] = useState('');
  const [onlyClassify, setOnlyClassify] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const emptyFolders = useCardFolders('party', partyId);
  const custom = useFileCategories('party');
  // The client's categories (decision 268): the fixed ones and those added in Settings.
  const options = [...TYPE_OPTIONS.filter((o) => o.value !== 'attachment'), ...(custom.data ?? []).map((c) => ({ value: `cat:${c.id}`, label: c.label })), { value: 'attachment', label: 'מסמך אחר' }];
  const canUpload = access.countries.some((c) => access.canEdit(c));
  const identity = useIdentity(partyId);
  const docs = useQuery({
    queryKey: ['documents', partyId],
    queryFn: async () => must(await supabase.from('documents')
      .select(`id, country_code, doc_type, storage_path, sensitive, file_name, uploaded_at, source, folder, ${SUMMARY_COLUMN}`)
      .eq('entity_type', 'party').eq('entity_id', partyId).order('uploaded_at').order('file_name')) as Doc[],
  });

  const previews = usePreviews(docs.data ?? []);

  async function open(d: Doc) {
    const log = await supabase.rpc('log_document_access', { doc: d.id });
    if (log.error) { notifications.show({ color: 'red', message: log.error.message }); return; }
    const link = await documentLink(d.storage_path, d.file_name);
    if (link.error) { notifications.show({ color: 'red', message: link.error }); return; }
    // A spreadsheet is shown here (decision 269); anything else opens in a new tab.
    if (isSheet(d.file_name ?? d.storage_path)) setSheet({ name: d.file_name ?? d.storage_path.split('/').pop() ?? '', url: link.url! });
    else window.open(link.url, '_blank');
  }
  const [sheet, setSheet] = useState<{ name: string; url: string } | null>(null);

  // Moving to "other" files a passport as an attachment; a power of attorney stays one.
  async function setType(d: Doc, type: string) {
    const { error } = await supabase.from('documents').update({ doc_type: type }).eq('id', d.id);
    if (error) notifications.show({ color: 'red', message: error.message });
    else notifications.show({ color: 'teal', message: `${d.file_name ?? 'המסמך'} סומן כ${DOC_TYPE_HE[type] ?? type}` });
    await qc.invalidateQueries({ queryKey: ['documents', partyId] });
  }

  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb={4}>
        <Title order={4}>מסמכים</Title>
        <Group gap="xs">
          {canUpload && access.canViewSensitive && !!docs.data?.length && (
            <Button size="xs" variant="light" leftSection={<IconId size={14} />} onClick={() => setScanning(true)}>זיהוי ת.ז. ודרכון מהמסמכים</Button>
          )}
          {canUpload && <Button size="xs" variant="light" leftSection={<IconUpload size={14} />} onClick={() => setUploading(true)}>הוספת מסמכים</Button>}
        </Group>
      </Group>
      {scanning && docs.data && (
        <IdFromScans partyId={partyId} current={identity.data?.id_number ?? null} currentPassport={identity.data?.passport_number ?? null} onClose={() => setScanning(false)}
          primary={docs.data.filter(isPassport)} others={docs.data.filter((d) => !isPassport(d))} />
      )}
      {sheet && (
        <Modal opened onClose={() => setSheet(null)} size="xl" title={sheet.name}>
          <SheetPreview url={sheet.url} name={sheet.name} />
          <Group justify="flex-end" mt="sm"><Button component="a" href={sheet.url} target="_blank" rel="noopener noreferrer" variant="light">הורדת הקובץ</Button></Group>
        </Modal>
      )}
      {uploading && <UploadDocuments partyId={partyId} countries={countries} onClose={() => setUploading(false)} />}
      <Group gap="xs" mb="xs" wrap="wrap">
        <SegmentedControl size="xs" value={view} onChange={(x) => { setView(x as typeof view); setPicked(new Set()); }}
          data={[{ value: 'types', label: 'לפי קטגוריה' }, { value: 'folders', label: 'לפי תיקיות' }]} />
        {(docs.data ?? []).some(toClassify) && <Button size="compact-xs" variant={onlyClassify ? 'filled' : 'light'} color="orange" onClick={() => { setOnlyClassify(!onlyClassify); setPicked(new Set()); }}>לסיווג ({(docs.data ?? []).filter(toClassify).length})</Button>}
      </Group>
      {canUpload && <MarkedActions entityType="party" entityId={partyId} country={null} docs={docs.data ?? []} picked={picked} folders={allFolders(docs.data ?? [], emptyFolders.data ?? [])}
        categories={options} onClear={() => setPicked(new Set())} onDone={() => setPicked(new Set())} />}
      <Text size="xs" c="dimmed" mb="sm">מסמכים רגישים מוצגים רק למי שיש לו הרשאה למסמכים רגישים במדינה. כל פתיחה, וגם הצגת התצוגה המקדימה, נרשמת.</Text>
      <QueryState q={docs}>{(all) => { const ds = onlyClassify ? all.filter(toClassify) : all; return ds.length || view === 'folders' ? (view === 'folders' ? (
        <FolderView docs={ds} empty={onlyClassify ? [] : emptyFolders.data ?? []} here={here} onGo={setHere}
          onNew={canUpload ? async (path) => { try { await makeFolder('party', partyId, null, path); await emptyFolders.refetch(); setHere(path); } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } } : undefined}
          render={(list) => <DocGrid docs={list} previews={previews} canChange={(d) => access.canEdit(d.country_code)} onOpen={open} onType={setType} options={options} picked={picked} onToggle={toggle} />} />
      ) : (
        <Stack>
          {([['דרכונים', ds.filter(isPassport)], ['מסמכים נוספים', ds.filter((d) => !isPassport(d))]] as const).map(([title, list]) => (
            <div key={title}>
              <Group gap="xs" mb={4}><Text fw={600} size="sm">{title}</Text><Badge size="sm" variant="light">{list.length}</Badge></Group>
              <DocGrid docs={list} previews={previews} canChange={(d) => access.canEdit(d.country_code)} onOpen={open} onType={setType} options={options} picked={picked} onToggle={toggle} />
            </div>
          ))}
        </Stack>
      )) : <Text c="dimmed" size="sm">אין מסמכים שאפשר להציג</Text>; }}</QueryState>
    </Paper>
  );
}

import { Anchor, Badge, Breadcrumbs, Button, Checkbox, Group, Paper, Select, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconFolder, IconFolderPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { must, supabase } from '../lib/supabase';
import { useFileGroups } from '../lib/fileCategories';
import { isSensitive } from '../lib/fileGroups';
import { owners, propertyTitle } from '../lib/format';
import { useClients, useProperties } from '../lib/queries';

// The files of a card in folders and in categories (decision 268): the folder view, the "to
// classify" files, and moving marked files to a folder or a category. Shared by the property's
// files and the client's documents.

export interface FolderDoc { id: string; folder?: string | null; doc_type: string }
export interface CategoryOption { value: string; label: string; sensitive?: boolean }

// "מסמך אחר": a file whose category was never chosen (decision 268).
export const TO_CLASSIFY = 'attachment';
export const toClassify = (d: FolderDoc) => d.doc_type === TO_CLASSIFY;

export function useCardFolders(entityType: 'party' | 'property', entityId: string) {
  return useQuery({
    queryKey: ['doc-folders', entityType, entityId],
    queryFn: async () => (must(await supabase.from('doc_folders').select('path').eq('entity_type', entityType).eq('entity_id', entityId)) as { path: string }[]).map((f) => f.path),
  });
}

// Every folder path on the card: those of its files, their parents, and the empty ones made here.
export function allFolders(docs: FolderDoc[], empty: string[]): string[] {
  const s = new Set<string>();
  for (const p of [...docs.map((d) => d.folder ?? ''), ...empty]) {
    const parts = p.split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) s.add(parts.slice(0, i).join('/'));
  }
  return [...s].sort((a, b) => a.localeCompare(b, 'he', { numeric: true }));
}
const inside = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
const countUnder = (docs: FolderDoc[], folder: string) => docs.filter((d) => inside(d.folder ?? '', folder)).length;

// One folder at a time: where you are, its subfolders, and its own files.
export function FolderView<D extends FolderDoc>({ docs, empty, here, onGo, onNew, render }: {
  docs: D[]; empty: string[]; here: string; onGo: (path: string) => void; onNew?: (path: string) => void; render: (docs: D[]) => React.ReactNode;
}) {
  const folders = allFolders(docs, empty);
  const depth = here ? here.split('/').length : 0;
  const subs = folders.filter((f) => (here ? f.startsWith(`${here}/`) : true) && f.split('/').length === depth + 1);
  const own = docs.filter((d) => (d.folder ?? '') === here);
  const [naming, setNaming] = useState<string | null>(null);
  const crumbs = here ? here.split('/') : [];
  return (
    <Stack gap="xs">
      <Group justify="space-between">
        <Breadcrumbs separator="›">
          <Anchor size="sm" onClick={() => onGo('')}>ראשי</Anchor>
          {crumbs.map((c, i) => <Anchor key={i} size="sm" onClick={() => onGo(crumbs.slice(0, i + 1).join('/'))} dir="auto">{c}</Anchor>)}
        </Breadcrumbs>
        {onNew && <Button size="compact-xs" variant="subtle" leftSection={<IconFolderPlus size={14} />} onClick={() => setNaming('')}>תיקייה חדשה</Button>}
      </Group>
      {naming !== null && (
        <Group gap="xs">
          <TextInput size="xs" placeholder="שם התיקייה" value={naming} onChange={(e) => setNaming(e.currentTarget.value.replace(/\//g, ' '))} data-autofocus w={220} />
          <Button size="xs" disabled={!naming.trim()} onClick={() => { onNew?.(here ? `${here}/${naming.trim()}` : naming.trim()); setNaming(null); }}>יצירה</Button>
          <Button size="xs" variant="default" onClick={() => setNaming(null)}>ביטול</Button>
        </Group>
      )}
      {subs.length > 0 && (
        <SimpleGrid cols={{ base: 2, sm: 3, md: 4, lg: 6 }} spacing="xs">
          {subs.map((f) => (
            <Paper key={f} withBorder p={8} radius="md" style={{ cursor: 'pointer' }} onClick={() => onGo(f)}>
              <Group gap={6} wrap="nowrap"><IconFolder size={20} color="#f59f00" style={{ flexShrink: 0 }} />
                <Text size="sm" fw={500} truncate dir="auto">{f.split('/').pop()}</Text><Badge size="xs" variant="light">{countUnder(docs, f)}</Badge></Group>
            </Paper>
          ))}
        </SimpleGrid>
      )}
      {own.length ? render(own) : !subs.length && <Text size="sm" c="dimmed">התיקייה ריקה</Text>}
    </Stack>
  );
}

export async function makeFolder(entityType: 'party' | 'property', entityId: string, country: string | null, path: string) {
  const r = await supabase.from('doc_folders').insert({ entity_type: entityType, entity_id: entityId, country_code: country, path });
  if (r.error && r.error.code !== '23505') throw new Error(r.error.message);
}

// What is done to the marked files: to a folder (one there, the top, or a new one) or to a
// category. A property's category sets whether the file is sensitive; a client's stay sensitive.
export function MarkedActions<D extends FolderDoc>({ entityType, entityId, country, docs, picked, folders, categories, onClear, onDone }: {
  entityType: 'party' | 'property'; entityId: string; country: string | null; docs: D[]; picked: Set<string>; folders: string[];
  categories: CategoryOption[]; onClear: () => void; onDone: () => void;
}) {
  const qc = useQueryClient();
  const [to, setTo] = useState<'folder' | 'category' | 'card' | null>(null);
  // Another card (decision 270): another property or client, any of them.
  const clients = useClients();
  const properties = useProperties();
  const groups = useFileGroups();
  const [card, setCard] = useState<string | null>(null);
  const [keepFolder, setKeepFolder] = useState(true);
  const cardOptions = [
    { group: 'נכסים', items: (properties.data ?? []).filter((p) => !(entityType === 'property' && p.id === entityId))
      .map((p) => ({ value: `property:${p.id}`, label: `${propertyTitle(p)} · ${owners(p) || 'ללא בעלים'}` })) },
    { group: 'לקוחות', items: (clients.data ?? []).filter((c) => !(entityType === 'party' && c.id === entityId))
      .map((c) => ({ value: `party:${c.id}`, label: c.display_name })) },
  ];
  const [folder, setFolder] = useState<string | null>(null);
  const [fresh, setFresh] = useState('');
  const [category, setCategory] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const marked = docs.filter((d) => picked.has(d.id));
  async function go() {
    setBusy(true);
    try {
      if (to === 'folder') {
        const path = folder === '__new' ? fresh.trim().replace(/^\/+|\/+$/g, '') : folder === '__top' ? '' : folder ?? '';
        if (folder === '__new' && path) await makeFolder(entityType, entityId, country, path);
        must(await supabase.from('documents').update({ folder: path || null }).in('id', marked.map((d) => d.id)));
      } else if (to === 'card' && card) {
        const [kind, id] = card.split(':') as ['property' | 'party', string];
        const prop = kind === 'property' ? (properties.data ?? []).find((p) => p.id === id) : null;
        for (const d of marked as unknown as (FolderDoc & { sensitive?: boolean; country_code?: string })[]) {
          must(await supabase.from('documents').update({
            entity_type: kind, entity_id: id, folder: keepFolder ? d.folder ?? null : null,
            // A client's documents are all sensitive; on a property the category decides.
            sensitive: kind === 'party' ? true : isSensitive(d.doc_type, groups),
            ...(prop ? { country_code: prop.country_code } : {}),
          }).eq('id', d.id));
        }
      } else if (to === 'category' && category) {
        const c = categories.find((x) => x.value === category);
        must(await supabase.from('documents').update({ doc_type: category, ...(entityType === 'property' && c?.sensitive !== undefined ? { sensitive: c.sensitive } : {}) }).in('id', marked.map((d) => d.id)));
      }
      notifications.show({ color: 'teal', message: `${marked.length} קבצים עודכנו` });
      await qc.invalidateQueries({ queryKey: ['documents'] });
      await qc.invalidateQueries({ queryKey: ['doc-folders', entityType, entityId] });
      setTo(null); onDone();
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
  }
  if (!marked.length) return null;
  const moveToOpen = to === 'category' && category && entityType === 'property' && categories.find((x) => x.value === category)?.sensitive === false && marked.some((d) => (d as unknown as { sensitive?: boolean }).sensitive);
  return (
    <Paper withBorder p="xs" bg="blue.0">
      <Group gap="xs" wrap="wrap">
        <Text size="sm" fw={600}>סומנו {marked.length}</Text>
        <Button size="compact-xs" variant={to === 'folder' ? 'filled' : 'light'} onClick={() => setTo('folder')}>העברה לתיקייה</Button>
        <Button size="compact-xs" variant={to === 'category' ? 'filled' : 'light'} onClick={() => setTo('category')}>שינוי קטגוריה</Button>
        <Button size="compact-xs" variant={to === 'card' ? 'filled' : 'light'} onClick={() => setTo('card')}>העברה לנכס או ללקוח אחר</Button>
        <Button size="compact-xs" variant="subtle" color="gray" onClick={onClear}>ניקוי הסימון</Button>
      </Group>
      {to && (
        <Group gap="xs" mt="xs" align="flex-end" wrap="wrap">
          {to === 'card' ? <>
            <Select size="xs" w={340} placeholder="לאיזה נכס או לקוח" searchable limit={60} value={card} onChange={setCard} data={cardOptions} nothingFoundMessage="לא נמצא" />
            <Checkbox size="xs" label="לשמור את התיקיות" checked={keepFolder} onChange={(e) => setKeepFolder(e.currentTarget.checked)} mb={6} />
          </> : to === 'folder' ? <>
            <Select size="xs" w={260} placeholder="לאיזו תיקייה" searchable value={folder} onChange={setFolder}
              data={[{ value: '__top', label: 'ראשי (בלי תיקייה)' }, ...folders.map((f) => ({ value: f, label: f.replace(/\//g, ' › ') })), { value: '__new', label: '+ תיקייה חדשה…' }]} />
            {folder === '__new' && <TextInput size="xs" w={240} placeholder="למשל: רכישה/חוזים" value={fresh} onChange={(e) => setFresh(e.currentTarget.value)} />}
          </> : <Select size="xs" w={260} placeholder="איזו קטגוריה" searchable value={category} onChange={setCategory} data={categories.map((c) => ({ value: c.value, label: c.label }))} />}
          <Button size="xs" onClick={go} loading={busy} disabled={to === 'card' ? !card : to === 'folder' ? !folder || (folder === '__new' && !fresh.trim()) : !category}>החלה</Button>
          {to === 'card' && card?.startsWith('property:') && entityType === 'party' && <Text size="xs" c="dimmed">בנכס, הקטגוריה תקבע אם הקובץ רגיש.</Text>}
          {moveToOpen && <Text size="xs" c="orange">שימו לב: הקטגוריה לא רגישה, וכל מי שרואה את הנכס יראה את הקבצים.</Text>}
        </Group>
      )}
    </Paper>
  );
}

// The check box on a file's card.
export function MarkBox({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return <Checkbox size="xs" aria-label="סימון" checked={on} onChange={() => undefined}
    onClick={(e) => { e.stopPropagation(); onToggle(); }} style={{ position: 'absolute', top: 6, insetInlineStart: 6, zIndex: 2 }} />;
}

export function ToClassifyBadge() {
  return <Badge size="xs" color="orange" variant="light">לסיווג</Badge>;
}

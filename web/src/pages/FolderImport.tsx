import { Alert, Anchor, Button, FileInput, Group, Paper, Progress, Select, Stack, Text, Title } from '@mantine/core';
import { IconFileZip } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccess } from '../lib/access';
import { docTypeFor, pathKey, skipReason } from '../lib/driveZip';
import { inboxId } from '../lib/folderMatch';
import { COUNTRY_HE } from '../lib/format';
import { must, supabase } from '../lib/supabase';
import type { Country } from '../lib/types';

// A country's Drive as ZIP files, into the documents inbox (SPEC decisions 217, 218): every file
// with its folders, nothing given to anyone yet; that is done in the inbox, any time. The ZIPs are
// read lazily (a file is unpacked when it is uploaded). A file already in the country (the same
// content, anywhere: a card or the inbox) is not uploaded again; bank details, passwords and cards,
// and system files, never are.

const safeName = (s: string) => s.normalize('NFKD').replace(/[^\w.-]+/g, '_').slice(-100);
export const MIME: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', mp4: 'video/mp4', mov: 'video/quicktime',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
type Entry = { path: string; size: number; zip: string; read: () => Promise<Blob> };

async function md5(b: Blob): Promise<string> {
  const { default: SparkMD5 } = await import('spark-md5');
  return SparkMD5.ArrayBuffer.hash(await b.arrayBuffer());
}

export function FolderImport() {
  const access = useAccess();
  const qc = useQueryClient();
  const countries = access.countries.filter((c) => access.canEdit(c));
  const [country, setCountry] = useState<Country | null>(countries.length === 1 ? countries[0] : null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; added: number; same: number; skipped: number; failed: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function read(files: File[]) {
    setEntries([]); setProgress(null); setError(null);
    if (!files.length) return;
    setReading(true);
    try {
      const { ZipReader, BlobReader, BlobWriter } = await import('@zip.js/zip.js');
      const all: Entry[] = [];
      for (const f of files) {
        for (const e of await new ZipReader(new BlobReader(f)).getEntries()) {
          if (e.directory || !e.getData) continue;
          all.push({ path: e.filename, size: e.uncompressedSize, zip: f.name, read: () => e.getData!(new BlobWriter()) });
        }
      }
      // One root folder for everything ("יון/…"): it is the country, not a level of its own.
      const roots = new Set(all.map((e) => e.path.split('/')[0]));
      const strip = roots.size === 1 && all.every((e) => e.path.includes('/'));
      setEntries(all.map((e) => ({ ...e, path: strip ? e.path.split('/').slice(1).join('/') : e.path })).filter((e) => e.path));
    } catch (e) { setError(`קריאת ה-ZIP נכשלה: ${(e as Error).message}`); } finally { setReading(false); }
  }

  const blocked = entries.filter((e) => skipReason({ path: e.path, size: e.size }));
  const todo = entries.filter((e) => !skipReason({ path: e.path, size: e.size }));

  async function upload() {
    const state = { done: 0, total: todo.length, added: 0, same: 0, skipped: blocked.length, failed: [] as string[] };
    setProgress({ ...state });
    // The content of everything the country already has.
    const have = new Set<string>();
    for (let from = 0; ; from += 1000) {
      const page = must(await supabase.from('documents').select('content_md5').eq('country_code', country!).not('content_md5', 'is', null).range(from, from + 999)) as { content_md5: string }[];
      page.forEach((d) => have.add(d.content_md5));
      if (page.length < 1000) break;
    }
    const inbox = inboxId(country!);
    // What did not go up, kept for the country's inbox (decision 245), in batches; and what went up
    // now clears an earlier line of its path.
    const skips: { country_code: string; path: string; reason: string; detail: string | null; zip_name: string; created_at: string; resolved_at: null }[] = [];
    const uploaded: string[] = [];
    const flush = async (force = false) => {
      if (skips.length && (force || skips.length >= 200)) {
        const r = await supabase.from('doc_upload_skips').upsert(skips.splice(0), { onConflict: 'country_code,path,reason' });
        if (r.error) state.failed.push(`רישום הקבצים שלא עלו: ${r.error.message}`);
      }
      if (uploaded.length && (force || uploaded.length >= 200)) {
        await supabase.from('doc_upload_skips').update({ resolved_at: new Date().toISOString() }).eq('country_code', country!).in('path', uploaded.splice(0)).is('resolved_at', null);
      }
    };
    const skip = (f: Entry, reason: 'blocked' | 'failed' | 'same', detail: string | null) =>
      skips.push({ country_code: country!, path: f.path, reason, detail, zip_name: f.zip, created_at: new Date().toISOString(), resolved_at: null });
    for (const f of blocked) skip(f, 'blocked', skipReason({ path: f.path, size: f.size }));
    for (const f of todo) {
      try {
        const blob = await f.read();
        const sum = await md5(blob);
        if (have.has(sum)) { state.same++; skip(f, 'same', null); continue; }
        const name = f.path.split('/').pop()!;
        const path = `${country}/inbox/f_${pathKey(f.path)}_${safeName(name)}`;
        const id = crypto.randomUUID();
        const row = await supabase.from('documents').insert({ id, entity_type: 'inbox', entity_id: inbox, country_code: country, doc_type: docTypeFor(f.path),
          storage_path: path, sensitive: true, file_name: name, source: `folder:${f.path}`.slice(0, 500), content_md5: sum });
        if (row.error?.code === '23505') { state.same++; skip(f, 'same', null); continue; }
        if (row.error) throw new Error(row.error.message);
        const up = await supabase.storage.from('documents').upload(path, blob, { upsert: true, contentType: MIME[name.split('.').pop()?.toLowerCase() ?? ''] });
        if (up.error) { await supabase.from('documents').delete().eq('id', id); throw new Error(up.error.message); }
        have.add(sum);
        state.added++;
        uploaded.push(f.path);
      } catch (e) { state.failed.push(`${f.path}: ${(e as Error).message}`); skip(f, 'failed', (e as Error).message.slice(0, 500)); } finally { state.done++; setProgress({ ...state }); await flush(); }
    }
    await flush(true);
    await qc.invalidateQueries({ queryKey: ['doc-inbox'] });
  }

  const running = !!progress && progress.done < progress.total;
  return (
    <Stack>
      <Title order={2}>העלאת תיקיות של מדינה (ZIP)</Title>
      <Text size="sm" c="dimmed">מורידים מהדרייב את התיקייה של מדינה (אפשר כמה קבצי ZIP). הכול עולה ל<Anchor component={Link} to="/doc-inbox">תיבת המסמכים</Anchor>, עם התיקיות, ושם משייכים ללקוחות ולנכסים מתי שרוצים. קובץ שכבר קיים במדינה (אותו תוכן) לא עולה שוב.</Text>
      <Group align="flex-end">
        <Select label="מדינה" w={180} data={countries.map((c) => ({ value: c, label: COUNTRY_HE[c] }))} value={country} onChange={(x) => setCountry(x as Country)} />
        <FileInput label="קבצי ZIP" multiple accept=".zip,application/zip" leftSection={<IconFileZip size={16} />} placeholder="בחירת קבצים" w={360} onChange={read} disabled={!country || running} clearable />
        {reading && <Text size="sm">קורא את רשימת הקבצים…</Text>}
      </Group>
      {error && <Alert color="red">{error}</Alert>}
      {entries.length > 0 && (
        <Paper withBorder p="sm">
          <Text size="sm">{entries.length} קבצים · יעלו {todo.length}{blocked.length ? ` · לא יעלו ${blocked.length} (פרטי בנק, סיסמאות, כרטיסים או קבצי מערכת)` : ''}</Text>
          {progress && <>
            <Progress value={(progress.done / Math.max(1, progress.total)) * 100} my={6} />
            <Text size="sm">{progress.done}/{progress.total} · עלו {progress.added} · כבר היו {progress.same}{progress.failed.length ? ` · נכשלו ${progress.failed.length}` : ''}</Text>
            {progress.failed.slice(0, 20).map((x) => <Text key={x} size="xs" c="red">{x}</Text>)}
            {!running && <Group gap="md"><Anchor component={Link} to={`/doc-inbox?country=${country}`} size="sm">לתיבת המסמכים ←</Anchor>
              <Anchor component={Link} to={`/doc-inbox?country=${country}&skipped=1`} size="sm">מה לא עלה ←</Anchor></Group>}
          </>}
          <Group justify="flex-end" mt="xs"><Button onClick={upload} loading={running} disabled={!todo.length || !!progress}>העלאה לתיבת המסמכים</Button></Group>
        </Paper>
      )}
    </Stack>
  );
}

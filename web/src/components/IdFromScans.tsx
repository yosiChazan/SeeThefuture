import { Alert, Badge, Button, Group, Modal, Progress, Stack, Table, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { IdReader } from '../lib/idocr';
import { savePassport, saveIdentity } from '../lib/queries';
import { supabase } from '../lib/supabase';

export interface ScanDoc { id: string; storage_path: string; file_name: string | null }
type How = 'mrz' | 'label' | 'digits';
interface Found { kind: 'id' | 'passport'; value: string; how: How; score: number; doc: ScanDoc }

const HOW_HE: Record<Found['kind'], Record<How, string>> = {
  id: { mrz: 'שורת הקוד בדרכון', label: 'ליד "מספר זהות"', digits: 'רצף של 9 ספרות' },
  passport: { mrz: 'שורת הקוד בדרכון', label: 'ליד "דרכון"', digits: '' },
};
const KIND_HE: Record<Found['kind'], string> = { id: 'תעודת זהות', passport: 'דרכון' };

// Reads the client's documents in the browser and offers the ID numbers found, each valid
// by the check digit (SPEC decision 66), and the passport numbers (decision 274: a number
// from the passport's code lines that passes their check digit comes first). Nothing is
// saved until a person picks one.
export function IdFromScans({ partyId, primary, others, current, currentPassport = null, onClose }: {
  partyId: string; primary: ScanDoc[]; others: ScanDoc[]; current: string | null; currentPassport?: string | null; onClose: () => void;
}) {
  const qc = useQueryClient();
  const reader = useRef(new IdReader());
  const [queue, setQueue] = useState<ScanDoc[]>(primary.length ? primary : others);
  const [extended, setExtended] = useState(!primary.length);
  const [done, setDone] = useState(0);
  const [found, setFound] = useState<Found[]>([]);
  const [failed, setFailed] = useState<string[]>([]);
  const [running, setRunning] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => () => { void reader.current.close(); }, []);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setRunning(true);
      for (const d of queue.slice(done)) {
        if (cancelled) return;
        try {
          await supabase.rpc('log_document_access', { doc: d.id });
          const file = await supabase.storage.from('documents').download(d.storage_path);
          if (file.error) throw new Error(file.error.message);
          const r = await reader.current.read(file.data);
          const add: Found[] = [
            ...r.ids.map((c) => ({ kind: 'id' as const, value: c.id, how: c.how, score: c.score, doc: d })),
            ...r.passports.map((c) => ({ kind: 'passport' as const, value: c.passport, how: c.how, score: c.score, doc: d })),
          ];
          if (!cancelled) setFound((f) => mergeFound(f, add));
        } catch (e) {
          if (!cancelled) setFailed((f) => [...f, `${d.file_name ?? d.storage_path}: ${(e as Error).message}`]);
        }
        if (!cancelled) setDone((n) => n + 1);
      }
      if (!cancelled) setRunning(false);
    })();
    return () => { cancelled = true; };
  }, [queue]); // eslint-disable-line react-hooks/exhaustive-deps

  const saved = (f: Found) => f.value === (f.kind === 'id' ? current : currentPassport);

  async function pick(f: Found) {
    setSaving(f.kind + f.value);
    try {
      if (f.kind === 'id') await saveIdentity(partyId, f.value, `ocr:${f.doc.id}`);
      else await savePassport(partyId, f.value);
      notifications.show({ color: 'teal', message: `${f.kind === 'id' ? 'מספר הזהות' : 'מספר הדרכון'} ${f.value} נשמר` });
      await qc.invalidateQueries({ queryKey: ['identity', partyId] });
      onClose();
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); setSaving(null); }
  }

  return (
    <Modal opened onClose={onClose} title="זיהוי תעודת זהות ודרכון מהמסמכים" size="lg">
      <Stack>
        <Text size="xs" c="dimmed">הקריאה נעשית במחשב שלך, והסריקות לא נשלחות לשום שירות. מספרי זהות מוצגים רק כשהם עוברים את ספרת הביקורת. לפני השמירה, כדאי לפתוח את המסמך ולוודא.</Text>
        <Progress value={queue.length ? (done / queue.length) * 100 : 100} animated={running} />
        <Text size="sm">{running ? `קורא מסמך ${Math.min(done + 1, queue.length)} מתוך ${queue.length}…` : `נקראו ${queue.length} מסמכים`}</Text>
        {found.length > 0 ? (
          <Table verticalSpacing="xs">
            <Table.Thead><Table.Tr><Table.Th>מה</Table.Th><Table.Th>מספר</Table.Th><Table.Th>איך נמצא</Table.Th><Table.Th>מסמך</Table.Th><Table.Th /></Table.Tr></Table.Thead>
            <Table.Tbody>
              {found.map((f) => (
                <Table.Tr key={f.kind + f.value}>
                  <Table.Td><Text size="xs">{KIND_HE[f.kind]}</Text></Table.Td>
                  <Table.Td dir="ltr" style={{ fontFamily: 'monospace' }}>{f.value}{saved(f) && <Badge size="xs" ml={6} color="teal" variant="light">שמור</Badge>}</Table.Td>
                  <Table.Td><Text size="xs">{HOW_HE[f.kind][f.how]}</Text></Table.Td>
                  <Table.Td><Text size="xs" dir="ltr" lineClamp={1}>{f.doc.file_name}</Text></Table.Td>
                  <Table.Td><Button size="xs" onClick={() => pick(f)} loading={saving === f.kind + f.value} disabled={saved(f)}>שמירה</Button></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        ) : !running && <Alert color="gray">לא נמצא מספר זהות או דרכון {extended ? 'במסמכים' : 'בדרכונים ובתעודות הזהות'}.</Alert>}
        {!running && !extended && others.length > 0 && (
          <Button variant="light" onClick={() => { setExtended(true); setQueue((q) => [...q, ...others]); }}>לחפש גם ב-{others.length} המסמכים הנוספים</Button>
        )}
        {failed.length > 0 && <Text size="xs" c="red">לא נקראו: {failed.join(' · ')}</Text>}
        <Group justify="flex-end"><Button variant="default" onClick={onClose}>סגירה</Button></Group>
      </Stack>
    </Modal>
  );
}

// The same number from several files: keep it once, with the best way it was found. ID numbers
// first, then passports, each best first.
function mergeFound(prev: Found[], add: Found[]): Found[] {
  const m = new Map(prev.map((f) => [f.kind + f.value, f]));
  for (const f of add) { const k = f.kind + f.value; const p = m.get(k); if (!p || p.score < f.score) m.set(k, f); }
  return [...m.values()].sort((a, b) => (a.kind === b.kind ? b.score - a.score : a.kind === 'id' ? -1 : 1));
}

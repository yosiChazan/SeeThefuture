import { ActionIcon, Button, Group, Loader, Modal, Stack, Table, Text, Tooltip } from '@mantine/core';
import { IconSparkles } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { AiFollowUp } from './AiFollowUp';

// An AI summary of one stored document (decision 280), only when the button is pressed: what the
// document is, a short summary, and a table when it holds data that reads best as one; then
// follow-up questions. Read with the user's own rights. The summary is kept with the document
// (decision 282): a filled button means one is ready, and opening it costs nothing; "summarize
// again" replaces it. Follow-up questions are not kept.

// The kinds of files the AI can read (function document-ai).
const READABLE = /\.(pdf|jpe?g|png|gif|webp|docx|docm|pptx|xlsx|xlsm|xls|xlsb|ods|txt|csv|md|json|xml|html?|eml)$/i;
export const canSummarize = (name: string) => READABLE.test(name);

type Out = { kind: string | null; summary: string; table: { columns: string[]; rows: string[][] } | null; at: string | null };
// `summary` comes from embedding the summary in the documents query: SUMMARY_COLUMN.
// PostgREST gives a one-to-one embed as an object; the client types it as a list. Either works.
export type SummaryRef = { created_at: string } | { created_at: string }[] | null;
const hasSummary = (s: SummaryRef | undefined) => (Array.isArray(s) ? s.length > 0 : !!s);
interface Doc { id: string; file_name: string | null; storage_path: string; summary?: SummaryRef }

// Add to a select on app.documents, so each row says whether a summary is ready.
export const SUMMARY_COLUMN = 'summary:document_summaries(created_at)';

// A button (full or a small icon) that opens the summary of a document.
// compact: an icon only; small: a small labelled button across a card (document inbox).
export function DocumentAiButton({ doc, compact = false, small = false }: { doc: Doc; compact?: boolean; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const [ready, setReady] = useState(hasSummary(doc.summary));
  useEffect(() => { if (hasSummary(doc.summary)) setReady(true); }, [doc.summary]);
  const tip = ready ? 'יש סיכום AI מוכן' : 'סיכום AI של המסמך';
  if (!canSummarize(doc.file_name ?? doc.storage_path)) return null;
  // A span that keeps clicks (also inside the modal, which React bubbles through) from reaching
  // a card that opens the document.
  return (
    <span onClick={(e) => e.stopPropagation()} style={{ display: small ? 'block' : 'inline-flex' }}>
      {compact ? (
        <Tooltip label={tip}>
          <ActionIcon size="sm" variant={ready ? 'filled' : 'subtle'} color="violet" aria-label={tip} onClick={() => setOpen(true)}>
            <IconSparkles size={15} />
          </ActionIcon>
        </Tooltip>
      ) : <Button size={small ? 'compact-xs' : 'sm'} fullWidth={small} variant={ready ? 'filled' : 'light'} color="violet" leftSection={<IconSparkles size={small ? 12 : 14} />} onClick={() => setOpen(true)}>{ready ? 'סיכום AI (מוכן)' : 'סיכום AI'}</Button>}
      {open && <DocumentAiModal doc={doc} onClose={() => setOpen(false)} onSaved={(fresh) => {
        setReady(true);
        // A new summary: the lists refetch, so every button on this document turns filled.
        if (fresh) for (const k of ['documents', 'doc-inbox', 'completeness-extra']) qc.invalidateQueries({ queryKey: [k] });
      }} />}
    </span>
  );
}

function DocumentAiModal({ doc, onClose, onSaved }: { doc: Doc; onClose: () => void; onSaved: (fresh: boolean) => void }) {
  const [out, setOut] = useState<Out | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true); setError(null);
    const { data, error: e } = await supabase.functions.invoke('document-ai', { body: { document_id: doc.id } });
    if (e) {
      let msg = e.message;
      try { msg = (await (e as { context?: Response }).context?.json())?.error ?? msg; } catch { /* keep */ }
      setError(msg);
    } else {
      const d = data as Omit<Out, 'at'> & { saved_at?: string | null };
      setOut({ kind: d.kind, summary: d.summary, table: d.table, at: d.saved_at ?? null });
      if (d.saved_at) onSaved(true);
    }
    setBusy(false);
  }
  // The kept summary first; the AI only when there is none.
  async function load() {
    setBusy(true); setError(null);
    const { data } = await supabase.from('document_summaries').select('kind, summary, data_table, created_at').eq('document_id', doc.id).maybeSingle();
    if (data) {
      setOut({ kind: data.kind, summary: data.summary, table: data.data_table, at: data.created_at });
      setBusy(false);
      onSaved(false);
    } else await run();
  }
  useEffect(() => { load(); }, [doc.id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const name = doc.file_name ?? doc.storage_path.split('/').pop();
  return (
    <Modal opened onClose={onClose} size="lg" title={<Text fw={600} c="violet.8">סיכום AI · <span dir="auto">{name}</span></Text>}>
      {busy ? (
        <Stack align="center" py="lg" gap="xs"><Loader color="violet" /><Text size="sm" c="dimmed">ה-AI קורא את המסמך…</Text></Stack>
      ) : error ? (
        <Stack gap="xs"><Text size="sm" c="red">{error}</Text><Button size="xs" variant="light" color="violet" w="fit-content" onClick={run}>ניסיון נוסף</Button></Stack>
      ) : out && (
        <Stack gap="xs">
          {out.kind && <Text size="sm" fw={600}>{out.kind}</Text>}
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{out.summary}</Text>
          {out.table && out.table.rows.length > 0 && (
            <Table.ScrollContainer minWidth={400}>
              <Table fz="xs" withTableBorder withColumnBorders verticalSpacing={3}>
                <Table.Thead><Table.Tr>{out.table.columns.map((c, i) => <Table.Th key={i}>{c}</Table.Th>)}</Table.Tr></Table.Thead>
                <Table.Tbody>{out.table.rows.map((r, i) => <Table.Tr key={i}>{r.map((c, j) => <Table.Td key={j} dir="auto">{c}</Table.Td>)}</Table.Tr>)}</Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
          <AiFollowUp fn="document-ai" body={{ document_id: doc.id }} />
          <Group justify="space-between" gap="xs">
            <Text size="10px" c="dimmed">נוצר ע"י AI מתוך המסמך{out.at ? ` ב-${new Date(out.at).toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })}, ונשמר עם המסמך` : ''}. כדאי לבדוק מול המסמך עצמו.</Text>
            <Button size="compact-xs" variant="subtle" color="violet" onClick={run}>סיכום מחדש</Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

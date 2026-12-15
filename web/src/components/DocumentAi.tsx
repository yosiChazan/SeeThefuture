import { ActionIcon, Button, Loader, Modal, Stack, Table, Text, Tooltip } from '@mantine/core';
import { IconSparkles } from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { AiFollowUp } from './AiFollowUp';

// An AI summary of one stored document (decision 280), only when the button is pressed: what the
// document is, a short summary, and a table when it holds data that reads best as one; then
// follow-up questions. Read with the user's own rights; nothing is stored.

// The kinds of files the AI can read (function document-ai).
const READABLE = /\.(pdf|jpe?g|png|gif|webp|docx|docm|pptx|xlsx|xlsm|xls|xlsb|ods|txt|csv|md|json|xml|html?|eml)$/i;
export const canSummarize = (name: string) => READABLE.test(name);

type Out = { kind: string; summary: string; table: { columns: string[]; rows: string[][] } | null };
interface Doc { id: string; file_name: string | null; storage_path: string }

// A button (full or a small icon) that opens the summary of a document.
export function DocumentAiButton({ doc, compact = false }: { doc: Doc; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!canSummarize(doc.file_name ?? doc.storage_path)) return null;
  // A span that keeps clicks (also inside the modal, which React bubbles through) from reaching
  // a card that opens the document.
  return (
    <span onClick={(e) => e.stopPropagation()} style={{ display: 'inline-flex' }}>
      {compact ? (
        <Tooltip label="סיכום AI של המסמך">
          <ActionIcon size="sm" variant="subtle" color="violet" aria-label="סיכום AI של המסמך" onClick={() => setOpen(true)}>
            <IconSparkles size={15} />
          </ActionIcon>
        </Tooltip>
      ) : <Button variant="light" color="violet" leftSection={<IconSparkles size={14} />} onClick={() => setOpen(true)}>סיכום AI</Button>}
      {open && <DocumentAiModal doc={doc} onClose={() => setOpen(false)} />}
    </span>
  );
}

function DocumentAiModal({ doc, onClose }: { doc: Doc; onClose: () => void }) {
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
    } else setOut(data as Out);
    setBusy(false);
  }
  useEffect(() => { run(); }, [doc.id]);   // eslint-disable-line react-hooks/exhaustive-deps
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
          <Text size="10px" c="dimmed">נוצר ע"י AI מתוך המסמך; לא נשמר. כדאי לבדוק מול המסמך עצמו.</Text>
        </Stack>
      )}
    </Modal>
  );
}

import { Button, Group, Stack, Text, Textarea } from '@mantine/core';
import { IconMessageQuestion } from '@tabler/icons-react';
import { useState } from 'react';
import { supabase } from '../lib/supabase';

// A follow-up question after an AI summary (decision 264): asked of the same function, with the
// questions and answers before it; shown here only, nothing is stored.
export type QA = { q: string; a: string };

export function AiFollowUp({ fn, body }: { fn: 'task-ai' | 'whatsapp-ai' | 'document-ai'; body: Record<string, unknown> }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [history, setHistory] = useState<QA[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function ask() {
    const question = q.trim();
    if (!question) return;
    setBusy(true); setError(null);
    const { data, error: e } = await supabase.functions.invoke(fn, { body: { ...body, question, history } });
    if (e) {
      let msg = e.message;
      try { msg = (await (e as { context?: Response }).context?.json())?.error ?? msg; } catch { /* keep */ }
      setError(msg);
    } else {
      setHistory((h) => [...h, { q: question, a: String((data as { answer?: string })?.answer ?? '') }]);
      setQ('');
    }
    setBusy(false);
  }
  if (!open) return <Button size="compact-xs" variant="subtle" color="violet" leftSection={<IconMessageQuestion size={14} />} onClick={() => setOpen(true)} w="fit-content">שאלת המשך</Button>;
  return (
    <Stack gap={6} mt={4}>
      {history.map((h, i) => (
        <Stack key={i} gap={2}>
          <Text size="xs" fw={600} c="violet.8">שאלה: {h.q}</Text>
          <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{h.a}</Text>
        </Stack>
      ))}
      <Group gap={6} align="flex-end" wrap="nowrap">
        <Textarea size="xs" autosize minRows={1} maxRows={4} style={{ flex: 1 }} placeholder="שאלה על מה שסוכם… (Enter שולח)" value={q} data-autofocus
          onChange={(e) => setQ(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }} />
        <Button size="xs" color="violet" loading={busy} disabled={!q.trim()} onClick={ask}>שאלה</Button>
        <Button size="xs" variant="subtle" color="gray" onClick={() => { setOpen(false); setHistory([]); }}>סגירה</Button>
      </Group>
      {error && <Text size="xs" c="red">{error}</Text>}
    </Stack>
  );
}

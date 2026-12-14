import { Anchor, Badge, Button, Group, Paper, Select, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconCheck, IconExternalLink, IconX } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { date, money } from '../lib/format';
import { must, supabase } from '../lib/supabase';
import type { Currency } from '../lib/types';
import { useOwnerTransfers } from './TransferConfirmations';

// Credits from Itai's company that the bank mailed and the system could not match by itself to
// one transfer to an owner (SPEC decision 279): a person picks the transfer, or sets it aside.

interface Receipt {
  id: string; received_on: string; amount: number; currency: Currency; holder: string | null;
  payer: string | null; details: string | null; mail_url: string | null; auto_ok: boolean;
}
interface Candidate { transaction_id: string; owner_name: string; occurred_on: string; owner_hint: boolean }

function useOpenReceipts() {
  return useQuery({
    queryKey: ['bank-receipts'],
    queryFn: async () => must(await supabase.from('bank_receipts')
      .select('id, received_on, amount, currency, holder, payer, details, mail_url, auto_ok')
      .eq('status', 'open').order('received_on')) as Receipt[],
  });
}

function ReceiptRow({ r, onDone }: { r: Receipt; onDone: () => Promise<void> }) {
  const cands = useQuery({
    queryKey: ['bank-receipts', r.id, 'candidates'],
    queryFn: async () => must(await supabase.rpc('receipt_candidates', { p_receipt: r.id })) as Candidate[],
  });
  const pending = useOwnerTransfers();
  const [other, setOther] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(f: () => PromiseLike<{ error: { message: string } | null }>, msg: string) {
    setBusy(true);
    const { error } = await f();
    setBusy(false);
    if (error) { notifications.show({ color: 'red', message: error.message }); return; }
    notifications.show({ color: 'teal', message: msg });
    await onDone();
  }
  const match = (t: string) => act(() => supabase.rpc('match_bank_receipt', { p_receipt: r.id, p_transaction: t }), 'ההעברה סומנה כמאומתת');
  const options = (pending.data ?? []).filter((t) => t.currency === r.currency).map((t) => ({
    value: t.transaction_id, label: `${t.owner_name} · ${money(Number(t.amount), t.currency)} · ${date(t.occurred_on)}`,
  }));
  const seen = new Set<string>();
  const uniqueOptions = options.filter((o) => (seen.has(o.value) ? false : (seen.add(o.value), true)));

  return (
    <Table.Tr>
      <Table.Td style={{ whiteSpace: 'nowrap' }}>{date(r.received_on)}</Table.Td>
      <Table.Td style={{ whiteSpace: 'nowrap' }}>{money(Number(r.amount), r.currency)}</Table.Td>
      <Table.Td>
        <Text size="sm" dir="ltr" ta="right">{r.holder}</Text>
        {r.details && <Text size="xs" c="dimmed" dir="ltr" ta="right" lineClamp={2}>{r.details}</Text>}
        {r.mail_url && <Anchor href={r.mail_url} target="_blank" size="xs"><Group gap={2} component="span">המייל <IconExternalLink size={11} /></Group></Anchor>}
      </Table.Td>
      <Table.Td>
        <Stack gap={4}>
          {(cands.data ?? []).map((c) => (
            <Group key={c.transaction_id} gap="xs" wrap="nowrap">
              <Button size="compact-xs" color="teal" variant="light" leftSection={<IconCheck size={12} />} loading={busy} onClick={() => match(c.transaction_id)}>
                {c.owner_name} · {date(c.occurred_on)}
              </Button>
              {c.owner_hint && <Badge size="xs" variant="light">שם / חוזה תואם</Badge>}
            </Group>
          ))}
          {cands.data && !cands.data.length && <Text size="xs" c="dimmed">אין העברה ממתינה באותו סכום</Text>}
          <Group gap="xs" wrap="nowrap">
            <Select size="xs" placeholder="העברה אחרת…" searchable data={uniqueOptions} value={other} onChange={setOther} w={260} />
            <Button size="compact-xs" variant="default" disabled={!other} loading={busy} onClick={() => other && match(other)}>התאמה</Button>
          </Group>
        </Stack>
      </Table.Td>
      <Table.Td>
        <Button size="compact-xs" color="gray" variant="subtle" leftSection={<IconX size={12} />} loading={busy}
          onClick={() => act(() => supabase.rpc('set_bank_receipt_ignored', { p_receipt: r.id, p_ignored: true }), 'הוסר מהרשימה')}>
          לא העברה לבעלים
        </Button>
      </Table.Td>
    </Table.Tr>
  );
}

export function BankReceipts() {
  const qc = useQueryClient();
  const list = useOpenReceipts();
  const rows = list.data ?? [];
  if (!rows.length) return null;
  const done = async () => {
    await qc.invalidateQueries({ queryKey: ['bank-receipts'] });
    await qc.invalidateQueries({ queryKey: ['owner-transfers'] });
  };
  return (
    <Paper withBorder p="md" style={{ borderColor: 'var(--mantine-color-blue-4)' }}>
      <Group justify="space-between" mb="sm">
        <Title order={4}>הודעות בנק על העברות של איתי שלא הותאמו</Title>
        <Badge color="blue">{rows.length}</Badge>
      </Group>
      <Text size="xs" c="dimmed" mb="xs">
        הבנק הודיע שכסף מהחברה של איתי נכנס לחשבון של בעלים, אבל המערכת לא מצאה בוודאות לאיזו העברה זה שייך. בוחרים את ההעברה, והיא מסומנת כמאומתת עם קישור למייל.
      </Text>
      <Table.ScrollContainer minWidth={760}>
        <Table verticalSpacing={6} fz="sm">
          <Table.Thead><Table.Tr><Table.Th>תאריך</Table.Th><Table.Th>סכום</Table.Th><Table.Th>בעל החשבון בבנק</Table.Th><Table.Th>העברה במערכת</Table.Th><Table.Th /></Table.Tr></Table.Thead>
          <Table.Tbody>{rows.map((r) => <ReceiptRow key={r.id} r={r} onDone={done} />)}</Table.Tbody>
        </Table>
      </Table.ScrollContainer>
    </Paper>
  );
}

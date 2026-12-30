import { Button, Group, Loader, Text } from '@mantine/core';
import { IconAlertTriangle, IconRepeat } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { date, money } from '../lib/format';
import { supabase } from '../lib/supabase';
import type { Currency } from '../lib/types';

// An item bought again for the same apartment (decision 328). When a manager's report is
// reviewed, the function repeat-items compares its expense rows with the apartment's posted
// expenses of the last 3 years; the review shows each find under its row. It never blocks approval.

export interface RepeatWarning {
  row_id: string;
  item: string;
  transaction: { id: string; occurred_on: string; description: string | null; entries: { amount: number; currency: Currency; account_id: string | null; property_id: string | null }[] };
}

export function useRepeatItems(batchId: string, run: boolean) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const tried = useRef(false);
  const q = useQuery({
    queryKey: ['repeat-items', batchId],
    queryFn: async () => {
      const [c, w] = await Promise.all([
        supabase.from('repeat_checks').select('checked_at, rows_checked').eq('batch_id', batchId).maybeSingle(),
        supabase.from('repeat_warnings').select('row_id, item, row:import_rows!inner(batch_id), transaction:transactions(id, occurred_on, description, entries(amount, currency, account_id, property_id))')
          .eq('row.batch_id', batchId),
      ]);
      if (c.error) throw c.error;
      if (w.error) throw w.error;
      const byRow = new Map<string, RepeatWarning[]>();
      for (const x of (w.data ?? []) as unknown as RepeatWarning[]) byRow.set(x.row_id, [...(byRow.get(x.row_id) ?? []), x]);
      for (const l of byRow.values()) l.sort((a, b) => b.transaction.occurred_on.localeCompare(a.transaction.occurred_on));
      return { check: c.data as { checked_at: string; rows_checked: number } | null, byRow, count: w.data?.length ?? 0 };
    },
  });

  async function check() {
    setBusy(true); setFailed(null);
    const { error } = await supabase.functions.invoke('repeat-items', { body: { batch_id: batchId } });
    setBusy(false);
    if (error) setFailed(error.message);
    await qc.invalidateQueries({ queryKey: ['repeat-items', batchId] });
  }

  // Once per open report that was never checked, by itself.
  useEffect(() => {
    if (!run || tried.current || !q.isSuccess || q.data.check) return;
    tried.current = true;
    void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, q.isSuccess, q.data?.check]);

  const status = (
    <Group gap="xs">
      <IconRepeat size={16} color="var(--mantine-color-gray-6)" />
      {busy ? (
        <><Loader size="xs" /><Text size="sm" c="dimmed">בודק אם פריטים בדוח כבר נקנו לאותן דירות...</Text></>
      ) : failed ? (
        <Text size="sm" c="dimmed">הבדיקה אם פריטים כבר נקנו לא הצליחה ({failed}).</Text>
      ) : q.data?.check ? (
        <Text size="sm" c={q.data.count ? 'orange.8' : 'dimmed'}>
          {q.data.count ? `${q.data.count} פריטים בדוח כבר נקנו לאותה דירה ב-3 השנים האחרונות (מסומנים בכתום).` : 'אף פריט בדוח לא נקנה כבר לאותה דירה ב-3 השנים האחרונות.'}
          {' '}נבדק {dayjs(q.data.check.checked_at).format('DD.MM.YYYY HH:mm')}.
        </Text>
      ) : <Text size="sm" c="dimmed">עוד לא נבדק אם פריטים בדוח כבר נקנו לאותן דירות.</Text>}
      {run && !busy && <Button size="compact-xs" variant="subtle" onClick={check}>{q.data?.check ? 'בדיקה מחדש' : 'לבדוק'}</Button>}
    </Group>
  );
  return { byRow: q.data?.byRow ?? new Map<string, RepeatWarning[]>(), status };
}

// What the earlier movement cost the apartment, per currency, never converted.
function cost(w: RepeatWarning, propertyId: string | null) {
  const m = new Map<Currency, number>();
  for (const e of w.transaction.entries) if (e.account_id && (!propertyId || e.property_id === propertyId)) m.set(e.currency, (m.get(e.currency) ?? 0) + Math.abs(Number(e.amount)));
  return [...m.entries()].map(([c, v]) => money(v, c)).join(' + ');
}

export function RepeatWarnings({ list, propertyId }: { list: RepeatWarning[] | undefined; propertyId: string | null }) {
  if (!list?.length) return null;
  return (
    <>
      {list.map((w) => (
        <Group key={w.transaction.id} gap={4} wrap="nowrap" align="flex-start" mt={2}>
          <IconAlertTriangle size={14} color="var(--mantine-color-orange-7)" style={{ flexShrink: 0, marginTop: 2 }} />
          <Text size="xs" c="orange.8">
            {w.item} כבר נקנה לדירה הזו ב-{date(w.transaction.occurred_on)}{cost(w, propertyId) ? ` ב-${cost(w, propertyId)}` : ''}
            {w.transaction.description ? ` ("${w.transaction.description}")` : ''}
          </Text>
        </Group>
      ))}
    </>
  );
}

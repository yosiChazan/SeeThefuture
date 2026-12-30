import { Badge, Group, Paper, Stack, Table, Text, TextInput } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconSearch } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { CATEGORY_HE, date, money } from '../lib/format';
import { mentions, searchWords } from '../lib/items';
import { supabase } from '../lib/supabase';
import type { Currency } from '../lib/types';

// "When was this bought for the apartment?" (decision 328): a search in all of the property's
// movements, in any language: "מזרן" also finds "матрас", "saltea" and "mattress".

interface Line { amount: number; currency: Currency; account_id: string | null; memo: string | null; transaction: { id: string; occurred_on: string; category: string; description: string | null; status: string } }

export function PropertyItemSearch({ propertyId }: { propertyId: string }) {
  const [text, setText] = useState('');
  const [typed] = useDebouncedValue(text, 250);
  const s = useMemo(() => searchWords(typed), [typed]);
  const q = useQuery({
    queryKey: ['property-item-search', propertyId], enabled: s.words.length > 0, staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('entries')
        .select('amount, currency, account_id, memo, transaction:transactions!inner(id, occurred_on, category, description, status)')
        .eq('property_id', propertyId).neq('transaction.status', 'void').limit(10000);
      if (error) throw error;
      return (data ?? []) as unknown as Line[];
    },
  });
  const found = useMemo(() => {
    const m = new Map<string, { t: Line['transaction']; lines: Line[] }>();
    for (const l of q.data ?? []) {
      if (!mentions(`${l.transaction.description ?? ''} ${l.memo ?? ''}`, s.words)) continue;
      if (!m.has(l.transaction.id)) m.set(l.transaction.id, { t: l.transaction, lines: [] });
      m.get(l.transaction.id)!.lines.push(l);
    }
    return [...m.values()].sort((a, b) => b.t.occurred_on.localeCompare(a.t.occurred_on));
  }, [q.data, s.words]);
  const cost = (lines: Line[]) => {
    const m = new Map<Currency, number>();
    for (const l of lines) if (l.account_id) m.set(l.currency, (m.get(l.currency) ?? 0) + Number(l.amount));
    return [...m.entries()].map(([c, v]) => money(v, c)).join(' + ');
  };

  return (
    <Paper withBorder p="sm">
      <Stack gap="xs">
        <TextInput leftSection={<IconSearch size={16} />} placeholder='מתי נקנה? למשל "מזרן", "דוד", "מזגן"' value={text}
          onChange={(e) => setText(e.currentTarget.value)} label="חיפוש פריט בכל התנועות של הדירה" />
        {s.words.length > 0 && (
          q.isLoading ? <Text size="sm" c="dimmed">מחפש...</Text>
          : q.error ? <Text size="sm" c="red">{(q.error as Error).message}</Text>
          : (
            <>
              <Text size="xs" c="dimmed">
                {s.item ? `מחפש "${s.item}" בכל השפות של הדוחות. ` : ''}
                {found.length ? `נמצאו ${found.length} תנועות.` : 'לא נמצאה אף תנועה.'}
              </Text>
              {found.length > 0 && (
                <Table.ScrollContainer minWidth={500}>
                  <Table verticalSpacing={4}>
                    <Table.Tbody>
                      {found.map(({ t, lines }) => (
                        <Table.Tr key={t.id}>
                          <Table.Td w={100}>{date(t.occurred_on)}</Table.Td>
                          <Table.Td w={120}><Text size="sm">{CATEGORY_HE[t.category] ?? t.category}</Text></Table.Td>
                          <Table.Td><Group gap={6}><Text size="sm">{t.description}</Text>{t.status === 'draft' && <Badge size="xs" color="orange" variant="light">לא אושרה</Badge>}</Group></Table.Td>
                          <Table.Td w={140}><Text size="sm" dir="ltr" ta="right">{cost(lines)}</Text></Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                </Table.ScrollContainer>
              )}
            </>
          )
        )}
      </Stack>
    </Paper>
  );
}

import { ActionIcon, Alert, Badge, Button, Checkbox, Group, Paper, Stack, Table, Text, TextInput, Title, Tooltip } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowDown, IconArrowUp, IconTrash } from '@tabler/icons-react';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { supabase } from '../lib/supabase';
import { useTxnCategories, type TxnCategory } from '../lib/txnCategories';

// Settings: the income and expense categories (SPEC decision 301). An admin adds categories,
// renames and orders any of them, and removes one of their own that no movement uses. A
// built-in category (the reports and the system rely on it) keeps its code and whether it is
// income or expense. Admin only.
export function TxnCategoriesSettings() {
  const qc = useQueryClient();
  const cats = useTxnCategories();
  const [label, setLabel] = useState('');
  const [dir, setDir] = useState({ income: false, expense: true });
  const [busy, setBusy] = useState(false);
  // The system's own categories (currency exchange, opening balance…) are not offered in the forms.
  const list = (cats.data ?? []).filter((c) => c.income || c.expense);
  const taken = (l: string) => (cats.data ?? []).some((c) => c.label.trim() === l.trim());

  async function run(p: PromiseLike<{ error: { message: string; code?: string } | null }>, ok: string) {
    setBusy(true);
    const { error } = await p;
    setBusy(false);
    const message = error?.code === '23503' ? 'יש תנועות בקטגוריה הזו, ולכן אי אפשר למחוק אותה.' : error?.message;
    notifications.show(error ? { color: 'red', message } : { color: 'teal', message: ok });
    await qc.invalidateQueries({ queryKey: ['txn_categories'] });
    return !error;
  }
  const add = async () => {
    const max = Math.max(0, ...list.filter((c) => c.position < 900).map((c) => c.position));
    if (await run(supabase.from('txn_categories').insert({ label: label.trim(), ...dir, position: max + 5 }), 'נוסף')) setLabel('');
  };
  const move = async (c: TxnCategory, d: -1 | 1) => {
    const other = list[list.indexOf(c) + d];
    if (!other) return;
    // Same position (e.g. two new ones): move this one just past the other.
    const mine = other.position === c.position ? other.position + d : other.position;
    await run(supabase.from('txn_categories').update({ position: mine }).eq('code', c.code), 'הסדר עודכן');
    await run(supabase.from('txn_categories').update({ position: c.position }).eq('code', other.code), 'הסדר עודכן');
  };
  const flag = (c: TxnCategory, k: 'income' | 'expense', on: boolean) => {
    const next = { income: c.income, expense: c.expense, [k]: on };
    if (!next.income && !next.expense) return;
    run(supabase.from('txn_categories').update(next).eq('code', c.code), 'עודכן');
  };

  return (
    <Paper withBorder p="md">
      <Title order={4} mb={4}>קטגוריות של הכנסות והוצאות</Title>
      <Text size="sm" c="dimmed" mb="sm">
        מה שמופיע ב"סוג" כשרושמים הכנסה או הוצאה בכרטיס הנכס ובכרטיס הלקוח, באותו סדר. שם שמשנים כאן מתעדכן בכל המסכים ובדוחות ללקוחות.
        קטגוריות קבועות (שהדוחות והמערכת נשענים עליהן) אפשר רק לשנות שם ולהזיז. קטגוריה שהוספתם נמחקת רק אם אין בה תנועות.
      </Text>
      <Stack gap="xs">
        {list.length > 0 && (
          <Table verticalSpacing={4}>
            <Table.Thead><Table.Tr><Table.Th>שם</Table.Th><Table.Th>הכנסה</Table.Th><Table.Th>הוצאה</Table.Th><Table.Th /></Table.Tr></Table.Thead>
            <Table.Tbody>{list.map((c, i) => (
              <Table.Tr key={c.code}>
                <Table.Td><Group gap="xs" wrap="nowrap">
                  <TextInput size="xs" defaultValue={c.label} maw={220} maxLength={40}
                    onBlur={(e) => { const v = e.currentTarget.value.trim(); if (v && v !== c.label) run(supabase.from('txn_categories').update({ label: v }).eq('code', c.code), 'השם עודכן'); }} />
                  {c.builtin && <Badge size="xs" variant="light" color="gray">קבועה</Badge>}
                </Group></Table.Td>
                <Table.Td><Checkbox checked={c.income} disabled={c.builtin || busy} onChange={(e) => flag(c, 'income', e.currentTarget.checked)} aria-label="הכנסה" /></Table.Td>
                <Table.Td><Checkbox checked={c.expense} disabled={c.builtin || busy} onChange={(e) => flag(c, 'expense', e.currentTarget.checked)} aria-label="הוצאה" /></Table.Td>
                <Table.Td><Group gap={2} justify="flex-end" wrap="nowrap">
                  <ActionIcon variant="subtle" disabled={i === 0 || busy} onClick={() => move(c, -1)} aria-label="למעלה"><IconArrowUp size={14} /></ActionIcon>
                  <ActionIcon variant="subtle" disabled={i === list.length - 1 || busy} onClick={() => move(c, 1)} aria-label="למטה"><IconArrowDown size={14} /></ActionIcon>
                  <Tooltip label={c.builtin ? 'קטגוריה קבועה, לא נמחקת' : 'מחיקה'}>
                    <ActionIcon variant="subtle" color="red" disabled={c.builtin || busy} aria-label="מחיקה"
                      onClick={() => run(supabase.from('txn_categories').delete().eq('code', c.code), 'נמחק')}><IconTrash size={14} /></ActionIcon>
                  </Tooltip>
                </Group></Table.Td>
              </Table.Tr>
            ))}</Table.Tbody>
          </Table>
        )}
        <Group align="flex-end" gap="md">
          <TextInput label="קטגוריה חדשה" placeholder="למשל: ניקיון" value={label} onChange={(e) => setLabel(e.currentTarget.value)} maxLength={40} w={240}
            error={label.trim() && taken(label) ? 'כבר קיימת' : undefined} />
          <Checkbox label="הכנסה" checked={dir.income} onChange={(e) => setDir({ ...dir, income: e.currentTarget.checked })} mb={8} />
          <Checkbox label="הוצאה" checked={dir.expense} onChange={(e) => setDir({ ...dir, expense: e.currentTarget.checked })} mb={8} />
          <Button onClick={add} loading={busy} disabled={!label.trim() || taken(label) || (!dir.income && !dir.expense)}>הוספה</Button>
        </Group>
        <Text size="xs" c="dimmed">בסטטיסטיקה, קטגוריה שסומנה הכנסה בלבד נספרת כהכנסה, וכל השאר כהוצאה.</Text>
        {cats.error && <Alert color="red">{(cats.error as Error).message}</Alert>}
      </Stack>
    </Paper>
  );
}

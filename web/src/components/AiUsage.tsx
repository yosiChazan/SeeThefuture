import { Button, Group, Paper, SegmentedControl, SimpleGrid, Table, Text, Title } from '@mantine/core';
import { IconExternalLink } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useMemo, useState } from 'react';
import { must, supabase } from '../lib/supabase';
import { useStaff } from './ManualTopics';

// How much the system used the AI (decision 265): every call, by kind, person and day, with the
// tokens. The cost in dollars is on the Claude Console (Usage / Cost), filtered by the API key.
const KIND_HE: Record<string, string> = {
  chat_summary: 'סיכום שיחה', chat_reply: 'תשובת AI ללקוח', chat_question: 'שאלת המשך על שיחה',
  task_summary: 'סיכום משימה', task_question: 'שאלת המשך על משימה',
  document_summary: 'סיכום מסמך', document_question: 'שאלת המשך על מסמך',
  agenda_propose: 'שורה לסדר יום', agenda_plan: 'סדר יום: מה עכשיו',
  ask_ai: 'חלון AI: שאלה על הנתונים',
};
interface Call { at: string; kind: string; user_id: string | null; input_tokens: number; output_tokens: number; cache_tokens: number }
const n = (x: number) => x.toLocaleString('he-IL');

export function AiUsage() {
  const [range, setRange] = useState<'7' | '30' | 'month' | 'all'>('month');
  const staff = useStaff();
  const from = range === 'all' ? null : range === 'month' ? dayjs().startOf('month') : dayjs().subtract(Number(range), 'day').startOf('day');
  const q = useQuery({
    queryKey: ['ai-calls', range],
    queryFn: async () => {
      const out: Call[] = [];
      for (let at = 0; ; at += 1000) {
        let qq = supabase.from('ai_calls').select('at, kind, user_id, input_tokens, output_tokens, cache_tokens').order('at', { ascending: false });
        if (from) qq = qq.gte('at', from.toISOString());
        const page = must(await qq.range(at, at + 999)) as Call[];
        out.push(...page);
        if (page.length < 1000) return out;
      }
    },
  });
  const calls = q.data ?? [];
  const group = (key: (c: Call) => string) => {
    const m = new Map<string, { n: number; inT: number; outT: number }>();
    for (const c of calls) { const k = key(c); const v = m.get(k) ?? m.set(k, { n: 0, inT: 0, outT: 0 }).get(k)!; v.n++; v.inT += c.input_tokens + c.cache_tokens; v.outT += c.output_tokens; }
    return [...m].sort((a, b) => b[1].n - a[1].n);
  };
  const byKind = useMemo(() => group((c) => KIND_HE[c.kind] ?? c.kind), [calls]);   // eslint-disable-line react-hooks/exhaustive-deps
  const byWho = useMemo(() => group((c) => (c.user_id ? staff.data?.find((s) => s.user_id === c.user_id)?.display_name ?? 'לא ידוע' : 'ה-AI עצמו (תשובות ללקוחות)')), [calls, staff.data]);   // eslint-disable-line react-hooks/exhaustive-deps
  const byDay = useMemo(() => group((c) => dayjs(c.at).format('YYYY-MM-DD')).sort((a, b) => b[0].localeCompare(a[0])), [calls]);   // eslint-disable-line react-hooks/exhaustive-deps
  const tokIn = calls.reduce((a, c) => a + c.input_tokens + c.cache_tokens, 0), tokOut = calls.reduce((a, c) => a + c.output_tokens, 0);
  const table = (title: string, rows: [string, { n: number; inT: number; outT: number }][], fmtKey = (k: string) => k) => (
    <div>
      <Text size="sm" fw={600} mb={4}>{title}</Text>
      <Table fz="xs" striped verticalSpacing={3}>
        <Table.Thead><Table.Tr><Table.Th /><Table.Th>פניות</Table.Th><Table.Th>טוקנים נכנסים</Table.Th><Table.Th>טוקנים יוצאים</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>{rows.map(([k, v]) => <Table.Tr key={k}><Table.Td>{fmtKey(k)}</Table.Td><Table.Td>{n(v.n)}</Table.Td><Table.Td>{n(v.inT)}</Table.Td><Table.Td>{n(v.outT)}</Table.Td></Table.Tr>)}</Table.Tbody>
      </Table>
    </div>
  );
  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm">
        <Title order={4}>שימוש ב-AI</Title>
        <SegmentedControl size="xs" value={range} onChange={(v) => setRange(v as typeof range)}
          data={[{ value: '7', label: '7 ימים' }, { value: '30', label: '30 יום' }, { value: 'month', label: 'החודש' }, { value: 'all', label: 'הכול' }]} />
      </Group>
      {/* Where the money is (Claude Console): balance and credit, and the cost by day. */}
      <Group gap="xs" mb="sm">
        <Button size="xs" variant="light" color="violet" component="a" href="https://platform.claude.com/settings/billing" target="_blank" rel="noopener noreferrer" rightSection={<IconExternalLink size={12} />}>יתרה ותשלום (Billing)</Button>
        <Button size="xs" variant="default" component="a" href="https://platform.claude.com/cost" target="_blank" rel="noopener noreferrer" rightSection={<IconExternalLink size={12} />}>עלות בדולרים (Cost)</Button>
        <Button size="xs" variant="default" component="a" href="https://platform.claude.com/usage" target="_blank" rel="noopener noreferrer" rightSection={<IconExternalLink size={12} />}>שימוש (Usage)</Button>
      </Group>
      <Text size="xs" c="dimmed" mb="sm">כל פנייה של המערכת ל-AI נספרת מ-{dayjs('2026-12-07').format('DD.MM.YYYY')}. העלות בדולרים מופיעה ב-Claude Console (platform.claude.com, בדפים Usage ו-Cost).</Text>
      {q.isLoading ? <Text size="sm" c="dimmed">טוען…</Text> : !calls.length ? <Text size="sm" c="dimmed">אין פניות בטווח הזה.</Text> : <>
        <SimpleGrid cols={{ base: 1, sm: 3 }} mb="md">
          <Paper withBorder p="sm"><Text size="xs" c="dimmed">פניות</Text><Text fw={700} fz={22}>{n(calls.length)}</Text></Paper>
          <Paper withBorder p="sm"><Text size="xs" c="dimmed">טוקנים נכנסים</Text><Text fw={700} fz={22}>{n(tokIn)}</Text></Paper>
          <Paper withBorder p="sm"><Text size="xs" c="dimmed">טוקנים יוצאים</Text><Text fw={700} fz={22}>{n(tokOut)}</Text></Paper>
        </SimpleGrid>
        <SimpleGrid cols={{ base: 1, md: 3 }}>
          {table('לפי סוג', byKind)}
          {table('לפי מי ששאל', byWho)}
          {table('לפי יום', byDay, (k) => dayjs(k).format('DD.MM.YYYY'))}
        </SimpleGrid>
      </>}
    </Paper>
  );
}

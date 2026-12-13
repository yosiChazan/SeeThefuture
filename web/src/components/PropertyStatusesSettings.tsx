import { ActionIcon, Alert, Badge, Button, Checkbox, ColorSwatch, Group, Paper, Select, Stack, Table, Text, TextInput, Title, Tooltip, useMantineTheme } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconArrowDown, IconArrowUp, IconLock, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { STATUS_COLORS, type PropertyStatusRow } from '../lib/propertyStatuses';
import { must, supabase } from '../lib/supabase';
import { usePropertyStatuses } from '../lib/usePropertyStatuses';

// Settings: the property statuses (SPEC decision 276). The office adds statuses, renames them,
// picks their colour and order, and marks which are outside the active portfolio (like sold).
// The original seven are built in: the app relies on them, so they are not deleted and keep
// whether they are active. A status that properties carry is not deleted. Admin only.
const COLOR_HE: Record<string, string> = {
  gray: 'אפור', dark: 'שחור', red: 'אדום', pink: 'ורוד', grape: 'סגול-ורוד', violet: 'סגול', indigo: 'כחול כהה',
  blue: 'כחול', cyan: 'תכלת', teal: 'טורקיז', green: 'ירוק', lime: 'ירוק בהיר', yellow: 'צהוב', orange: 'כתום',
};

function ColorPick({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const theme = useMantineTheme();
  return (
    <Select size="xs" w={140} allowDeselect={false} value={value} onChange={(v) => v && onChange(v)}
      data={STATUS_COLORS.map((c) => ({ value: c, label: COLOR_HE[c] }))}
      leftSection={<ColorSwatch size={12} color={theme.colors[value]?.[6] ?? value} />}
      renderOption={({ option }) => <Group gap={6}><ColorSwatch size={12} color={theme.colors[option.value]?.[6]} />{option.label}</Group>} />
  );
}

export function PropertyStatusesSettings() {
  const qc = useQueryClient();
  const statuses = usePropertyStatuses();
  const used = useQuery({
    queryKey: ['property_status_use'],
    queryFn: async () => {
      const rows = must(await supabase.from('properties').select('status')) as { status: string }[];
      const m = new Map<string, number>();
      for (const r of rows) m.set(r.status, (m.get(r.status) ?? 0) + 1);
      return m;
    },
  });
  const [label, setLabel] = useState('');
  const [color, setColor] = useState('gray');
  const [inactive, setInactive] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = statuses.data ?? [];
  const taken = (l: string) => list.some((s) => s.label.trim() === l.trim());

  async function run(p: PromiseLike<{ error: { message: string } | null }>, ok: string) {
    setBusy(true);
    const { error } = await p;
    setBusy(false);
    notifications.show(error ? { color: 'red', message: /foreign key/i.test(error.message) ? 'יש נכסים בסטטוס הזה: קודם מעבירים אותם לסטטוס אחר' : error.message } : { color: 'teal', message: ok });
    await qc.invalidateQueries({ queryKey: ['property_statuses'] });
    await qc.invalidateQueries({ queryKey: ['property_status_use'] });
    return !error;
  }
  const update = (s: PropertyStatusRow, patch: Partial<PropertyStatusRow>, ok: string) =>
    run(supabase.from('property_statuses').update(patch).eq('code', s.code), ok);
  const add = async () => {
    const max = Math.max(0, ...list.map((s) => s.position));
    if (await run(supabase.from('property_statuses').insert({ label: label.trim(), color, inactive, position: max + 10 }), 'הסטטוס נוסף')) {
      setLabel(''); setColor('gray'); setInactive(false);
    }
  };
  const move = async (s: PropertyStatusRow, dir: -1 | 1) => {
    const other = list[list.indexOf(s) + dir];
    if (!other) return;
    await update(s, { position: other.position }, 'הסדר עודכן');
    await update(other, { position: s.position }, 'הסדר עודכן');
  };

  return (
    <Paper withBorder p="md">
      <Title order={4} mb={4}>סטטוסים של נכסים</Title>
      <Text size="sm" c="dimmed" mb="sm">
        לבחירה בכרטיס הנכס ולסינון ברשימת הנכסים. סטטוס "לא בתיק הפעיל" (כמו נמכר) לא נספר בסטטיסטיקות ובהשלמת פרטים,
        ולקוח שכל הנכסים שלו בסטטוס כזה הוא לקוח לשעבר. הסטטוסים המקוריים (עם מנעול) מובנים במערכת: אפשר לשנות את השם, הצבע והסדר, לא למחוק.
        סטטוס שיש בו נכסים לא נמחק.
      </Text>
      <Stack gap="xs">
        {list.length > 0 && (
          <Table verticalSpacing={4}>
            <Table.Thead><Table.Tr><Table.Th>שם</Table.Th><Table.Th>צבע</Table.Th><Table.Th>לא בתיק הפעיל</Table.Th><Table.Th>נכסים</Table.Th><Table.Th /></Table.Tr></Table.Thead>
            <Table.Tbody>{list.map((s, i) => {
              const n = used.data?.get(s.code) ?? 0;
              return (
                <Table.Tr key={s.code}>
                  <Table.Td><Group gap={6} wrap="nowrap">
                    <TextInput size="xs" defaultValue={s.label} key={s.label} maw={220} maxLength={40}
                      onBlur={(e) => { const v = e.currentTarget.value.trim(); if (v && v !== s.label) update(s, { label: v }, 'השם עודכן'); }} />
                    <Badge color={s.color} variant="light">{s.label}</Badge>
                  </Group></Table.Td>
                  <Table.Td><ColorPick value={s.color} onChange={(v) => update(s, { color: v }, 'הצבע עודכן')} /></Table.Td>
                  <Table.Td><Checkbox checked={s.inactive} disabled={s.builtin || busy}
                    onChange={(e) => update(s, { inactive: e.currentTarget.checked }, 'עודכן')} /></Table.Td>
                  <Table.Td><Text size="sm">{used.data ? n : '…'}</Text></Table.Td>
                  <Table.Td><Group gap={2} justify="flex-end" wrap="nowrap">
                    <ActionIcon variant="subtle" disabled={i === 0 || busy} onClick={() => move(s, -1)} aria-label="למעלה"><IconArrowUp size={14} /></ActionIcon>
                    <ActionIcon variant="subtle" disabled={i === list.length - 1 || busy} onClick={() => move(s, 1)} aria-label="למטה"><IconArrowDown size={14} /></ActionIcon>
                    {s.builtin
                      ? <Tooltip label="מובנה במערכת"><ActionIcon variant="subtle" color="gray" aria-label="מובנה"><IconLock size={14} /></ActionIcon></Tooltip>
                      : <Tooltip label={n ? `יש ${n} נכסים בסטטוס הזה` : 'מחיקה'}>
                          <ActionIcon variant="subtle" color="red" disabled={n > 0 || busy}
                            onClick={() => run(supabase.from('property_statuses').delete().eq('code', s.code), 'הסטטוס נמחק')} aria-label="מחיקה"><IconTrash size={14} /></ActionIcon>
                        </Tooltip>}
                  </Group></Table.Td>
                </Table.Tr>
              );
            })}</Table.Tbody>
          </Table>
        )}
        <Group align="flex-end" gap="xs">
          <TextInput label="סטטוס חדש" placeholder="למשל: בהקפאה" value={label} onChange={(e) => setLabel(e.currentTarget.value)} maxLength={40} w={220}
            error={label.trim() && taken(label) ? 'כבר קיים' : undefined} />
          <ColorPick value={color} onChange={setColor} />
          <Checkbox label="לא בתיק הפעיל" checked={inactive} onChange={(e) => setInactive(e.currentTarget.checked)} mb={6} />
          <Button onClick={add} loading={busy} disabled={!label.trim() || taken(label)}>הוספה</Button>
        </Group>
        {statuses.error && <Alert color="red">{(statuses.error as Error).message}</Alert>}
      </Stack>
    </Paper>
  );
}

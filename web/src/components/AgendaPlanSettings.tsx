import { Button, Group, NumberInput, Paper, Stack, Switch, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useEffect, useState } from 'react';
import { DEFAULT_PLAN, fmtMinutes, planMinutes, type PlanSettings } from '../lib/agenda';
import { usePlanSettings, useSavePlanSettings } from '../lib/agendaSettings';
import { useAgenda } from './Agenda';

/** How long each line gets in the day plan (decision 323): set minutes, and whether (and from how
 *  many measured lines) to move to the person's own average. Personal: each user has their own. */
export function AgendaPlanSettings() {
  const q = usePlanSettings();
  const save = useSavePlanSettings();
  const agenda = useAgenda();
  const [s, setS] = useState<PlanSettings>(DEFAULT_PLAN);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data) setS(q.data); }, [q.data]);
  const now = planMinutes(agenda.data ?? [], s);
  const changed = JSON.stringify(s) !== JSON.stringify(q.data);
  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Title order={4}>סדר היום: משך משימה בשיבוץ ביומן</Title>
        <Text size="sm" c="dimmed">ההגדרה אישית: כל משתמש קובע לעצמו. משימה שנתת לה משך בעצמך, פגישות ואירועי יומן שומרים על המשך שלהם.</Text>
        <Group align="end">
          <NumberInput label="דקות לכל משימה" w={160} min={5} max={240} step={5} value={s.task_minutes}
            onChange={(v) => setS({ ...s, task_minutes: Math.max(5, Math.min(240, Number(v) || 5)) })} />
        </Group>
        <Switch label="לעבור לממוצע שלי כשיש מספיק משימות שנמדדו" checked={s.use_average} onChange={(e) => setS({ ...s, use_average: e.currentTarget.checked })} />
        {s.use_average && <NumberInput label="מכמה משימות שנמדדו" w={160} min={3} max={50} value={s.min_measured}
          onChange={(v) => setS({ ...s, min_measured: Math.max(3, Math.min(50, Number(v) || 25)) })} />}
        <Text size="sm">
          עכשיו: {fmtMinutes(now.minutes)} למשימה {now.byAverage ? '(הממוצע שלך)' : '(לפי ההגדרה)'} · נמדדו {now.measured} משימות
          {s.use_average && !now.byAverage ? `, עוד ${Math.max(0, s.min_measured - now.measured)} עד הממוצע` : ''}.
        </Text>
        <Text size="xs" c="dimmed">משימה נמדדת כשלוחצים עליה "התחלתי" ואחר כך ✓ (בין 2 דקות ל-8 שעות). הממוצע הוא של 50 האחרונות.</Text>
        <Group justify="flex-end">
          <Button size="xs" loading={busy} disabled={!changed} onClick={async () => {
            setBusy(true);
            try { await save(s); notifications.show({ color: 'teal', message: 'נשמר' }); }
            catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
          }}>שמירה</Button>
        </Group>
      </Stack>
    </Paper>
  );
}

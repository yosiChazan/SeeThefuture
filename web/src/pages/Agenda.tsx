import { Alert, Badge, Box, Button, Grid, Group, Paper, Stack, Text, Title } from '@mantine/core';
import { IconPictureInPictureOn, IconWindowMaximize } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { AddToAgendaButton, AgendaBoard, openMiniWindow, useAgenda, useAgendaFloat } from '../components/Agenda';
import { useMe } from '../components/ManualTopics';
import { must, supabase } from '../lib/supabase';

// The personal agenda page (decision 294): the checklist, the open office tasks that are with me
// and not yet on it, and the floating window.
export function Agenda() {
  const float = useAgendaFloat();
  return (
    <Stack maw={1100}>
      <Group justify="space-between">
        <Title order={2}>סדר יום</Title>
        <Group gap="xs">
          <Button size="xs" variant="light" leftSection={<IconPictureInPictureOn size={16} />} onClick={() => float?.open()}>
            {float?.isOpen ? 'החלון הצף פתוח' : 'חלון צף'}</Button>
          <Button size="xs" variant="default" leftSection={<IconWindowMaximize size={16} />} onClick={openMiniWindow}>חלון נפרד</Button>
        </Group>
      </Group>
      <Grid>
        <Grid.Col span={{ base: 12, md: 7 }}>
          <Paper withBorder p="md"><AgendaBoard /></Paper>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 5 }}>
          <Stack>
            <FromMyTasks />
            <Alert color="gray" title="בכל מקום">
              <Text size="sm"><b>חלון צף</b> נשאר מעל כל החלונות במחשב (גם מחוץ לדפדפן) כל עוד לשונית המערכת פתוחה. עובד ב-Chrome וב-Edge.</Text>
              <Text size="sm" mt={6}><b>חלון נפרד</b> הוא סדר היום לבד. בכתובת <Text span ff="monospace" size="xs">/agenda/mini</Text> אפשר להתקין אותו כאפליקציה
                (Chrome: תפריט ⋮ ← "העברה, שמירה ושיתוף" ← "התקנת הדף כאפליקציה") או להוסיף למסך הבית בטלפון.</Text>
            </Alert>
          </Stack>
        </Grid.Col>
      </Grid>
    </Stack>
  );
}

interface MyTask { id: string; subject: string; priority: string; status: string; kind?: string }

/** Open office tasks that are with me and not on my agenda yet, each one press away. */
function FromMyTasks() {
  const me = useMe();
  const agenda = useAgenda();
  const q = useQuery({
    queryKey: ['agenda-my-tasks', me], enabled: !!me,
    queryFn: async () => must(await supabase.from('office_tasks').select('id, subject, priority, status, kind, office_task_assignees!inner(user_id)')
      .eq('office_task_assignees.user_id', me).neq('status', 'done').order('updated_at', { ascending: false }).limit(50)) as MyTask[],
  });
  const onAgenda = new Set((agenda.data ?? []).filter((i) => i.source_kind === 'task' && !i.done_at).map((i) => i.source_id));
  const list = (q.data ?? []).filter((t) => !onAgenda.has(t.id));
  return (
    <Paper withBorder p="md">
      <Text fw={600}>משימות שלך שלא בסדר היום</Text>
      <Text size="xs" c="dimmed" mb="xs">משימות שמשויכות אליך נכנסות לבד. כאן מופיעות אלה שמחקת מסדר היום.</Text>
      {!list.length && <Text size="sm" c="dimmed">{q.isLoading ? 'טוען…' : 'כל המשימות הפתוחות שלך בסדר היום.'}</Text>}
      <Stack gap={4}>
        {list.map((t) => (
          <Group key={t.id} justify="space-between" wrap="nowrap" gap="xs">
            <Box style={{ minWidth: 0 }}>
              <Text size="sm" component={Link} to={`/tasks?task=${t.id}`} lineClamp={1}>{t.subject}</Text>
              <Group gap={4}>
                {t.kind === 'question' && <Badge size="xs" variant="light">שאלה</Badge>}
                {t.priority === 'high' && <Badge size="xs" color="red" variant="dot">דחוף</Badge>}
                {t.status === 'in_progress' && <Badge size="xs" color="teal" variant="light">בטיפול</Badge>}
              </Group>
            </Box>
            <AddToAgendaButton variant="icon" src={{ source: 'task', id: t.id, label: t.subject }} />
          </Group>
        ))}
      </Stack>
    </Paper>
  );
}

/** The agenda alone, in a small window of its own (or installed as an app, or on a phone). */
export function AgendaMini() {
  useEffect(() => {
    document.title = 'סדר יום';
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = '/agenda.webmanifest';
    document.head.appendChild(link);
    return () => link.remove();
  }, []);
  // A link opens in the office window that opened this one, or in a new tab.
  const openPath = (path: string) => {
    const o = window.opener as Window | null;
    if (o && !o.closed) { o.location.assign(path); o.focus(); } else window.open(path, '_blank');
  };
  return (
    <Box p="sm" maw={520} mx="auto">
      <Group justify="space-between" mb="xs"><Title order={4}>סדר יום</Title><Button size="compact-xs" variant="subtle" component="a" href="/agenda" target="_blank">למערכת</Button></Group>
      <AgendaBoard compact onOpenPath={openPath} />
    </Box>
  );
}

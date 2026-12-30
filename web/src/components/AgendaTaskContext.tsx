import { Anchor, Badge, Box, Group, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useState } from 'react';
import type { AgendaItem } from '../lib/agenda';
import { COUNTRY_HE, propertyTitle } from '../lib/format';
import { STATUS_HE, type OfficeTask, type TaskEvent, type TaskLink } from '../lib/officeTasks';
import { must, supabase } from '../lib/supabase';

// A task's line on the agenda carries the task's whole context (decision 321): what it says, who
// and what it is about (client, apartment, country...), who opened it and who has it, its state, and
// the latest replies. Read live from the task (with the person's own rights), so it never goes stale.

export interface TaskContext {
  task: OfficeTask;
  links: { label: string; path: string | null }[];
  author: string;
  assignees: string[];
  replies: { who: string; body: string; at: string }[];
}

type Raw = OfficeTask & { office_task_links: TaskLink[] };

export function useAgendaTaskContext(items: AgendaItem[]) {
  const ids = [...new Set(items.filter((i) => i.source_kind === 'task' && i.source_id && !i.done_at).map((i) => i.source_id!))].sort();
  return useQuery({
    queryKey: ['agenda-task-context', ids],
    enabled: ids.length > 0,
    staleTime: 60_000,
    refetchInterval: 120_000,
    queryFn: async () => {
      const [tasks, events, people] = await Promise.all([
        supabase.from('office_tasks').select('*, office_task_assignees(id, user_id, party_id), office_task_links(id, kind, entity_id, country_code)').in('id', ids),
        supabase.from('office_task_events').select('id, task_id, kind, body, created_by, created_at').in('task_id', ids).eq('kind', 'reply').order('created_at', { ascending: false }).limit(ids.length * 5),
        supabase.rpc('task_people'),
      ]);
      const ts = must(tasks) as Raw[];
      const evs = must(events) as TaskEvent[];
      const users = new Map((must(people) as { user_id: string; display_name: string }[]).map((p) => [p.user_id, p.display_name]));
      // The names of what the tasks are about, only those.
      const links = ts.flatMap((t) => t.office_task_links);
      const idsOf = (k: TaskLink['kind']) => [...new Set(links.filter((l) => l.kind === k && l.entity_id).map((l) => l.entity_id!))];
      const partyIds = [...new Set([...idsOf('client'), ...idsOf('contact'), ...ts.flatMap((t) => t.office_task_assignees.map((a) => a.party_id).filter((p): p is string => !!p))])];
      const [parties, props, cities, projects] = await Promise.all([
        partyIds.length ? supabase.from('parties').select('id, display_name').in('id', partyIds) : null,
        idsOf('property').length ? supabase.from('properties').select('id, unit_no, building:buildings(name, name_he, project:projects(name, name_he))').in('id', idsOf('property')) : null,
        idsOf('city').length ? supabase.from('cities').select('id, name_he').in('id', idsOf('city')) : null,
        idsOf('project').length ? supabase.from('projects').select('id, name').in('id', idsOf('project')) : null,
      ]);
      const party = new Map(((parties ? must(parties) : []) as { id: string; display_name: string }[]).map((p) => [p.id, p.display_name]));
      type Prop = Parameters<typeof propertyTitle>[0] & { id: string };
      const prop = new Map(((props ? must(props) : []) as unknown as Prop[]).map((p) => [p.id, propertyTitle(p)]));
      const city = new Map(((cities ? must(cities) : []) as { id: string; name_he: string }[]).map((c) => [c.id, c.name_he]));
      const project = new Map(((projects ? must(projects) : []) as { id: string; name: string }[]).map((p) => [p.id, p.name]));
      const linkOf = (l: TaskLink) => {
        const id = l.entity_id ?? '';
        switch (l.kind) {
          case 'client': return { label: `לקוח: ${party.get(id) ?? ''}`, path: `/clients/${id}` };
          case 'contact': return { label: `איש קשר: ${party.get(id) ?? ''}`, path: `/contacts/${id}` };
          case 'property': return { label: prop.get(id) ?? 'נכס', path: `/properties/${id}` };
          case 'country': return { label: COUNTRY_HE[l.country_code as keyof typeof COUNTRY_HE] ?? l.country_code ?? '', path: null };
          case 'city': return { label: `עיר: ${city.get(id) ?? ''}`, path: null };
          case 'project': return { label: `פרויקט: ${project.get(id) ?? ''}`, path: null };
        }
      };
      const out = new Map<string, TaskContext>();
      for (const t of ts) out.set(t.id, {
        task: t,
        links: t.office_task_links.map(linkOf),
        author: users.get(t.created_by) ?? 'לא ידוע',
        assignees: t.office_task_assignees.map((a) => (a.user_id ? users.get(a.user_id) : a.party_id ? party.get(a.party_id) : null) ?? 'לא ידוע'),
        replies: evs.filter((e) => e.task_id === t.id && e.body).slice(0, 3)
          .map((e) => ({ who: (e.created_by ? users.get(e.created_by) : null) ?? 'המערכת', body: e.body!, at: e.created_at })),
      });
      return out;
    },
  });
}

/** Under the line: the task's text, what it is about, who, and the latest reply; "עוד" opens the rest. */
export function TaskContextView({ ctx, compact, open, startOpen = false }: { ctx: TaskContext; compact: boolean; open: (path: string) => void; startOpen?: boolean }) {
  const [more, setMore] = useState(startOpen);
  const t = ctx.task;
  const body = (t.body ?? '').trim();
  const hasMore = body.length > 140 || body.split('\n').length > 2 || ctx.replies.length > 0;
  return (
    <Box mt={4} pl={6} style={{ borderInlineStart: '2px solid var(--mantine-color-grape-2)' }}>
      {ctx.links.length > 0 && <Group gap={4} mb={2}>{ctx.links.map((l, k) => (
        <Badge key={k} size="xs" variant="light" color="grape" radius="sm" style={{ textTransform: 'none', cursor: l.path ? 'pointer' : undefined }}
          onClick={l.path ? () => open(l.path!) : undefined}>{l.label}</Badge>))}</Group>}
      {body && <Text size="xs" c="dark.4" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} lineClamp={more ? undefined : compact ? 2 : 3}>{body}</Text>}
      <Text size="xs" c="dimmed">
        {STATUS_HE[t.status]} · נפתחה ע״י {ctx.author} {dayjs(t.created_at).format('DD.MM')}{ctx.assignees.length ? ` · בטיפול של ${ctx.assignees.join(', ')}` : ''}
      </Text>
      {more && ctx.replies.length > 0 && <Box mt={2}>
        {[...ctx.replies].reverse().map((r, k) => (
          <Text key={k} size="xs" style={{ overflowWrap: 'anywhere' }}><b>{r.who}</b> <Text span size="xs" c="dimmed">{dayjs(r.at).format('DD.MM HH:mm')}</Text>: {r.body.length > 400 ? `${r.body.slice(0, 400)}…` : r.body}</Text>
        ))}
      </Box>}
      {!more && ctx.replies[0] && <Text size="xs" c="dimmed" lineClamp={1}>תגובה אחרונה, {ctx.replies[0].who}: {ctx.replies[0].body}</Text>}
      {hasMore && <Anchor component="button" size="xs" onClick={() => setMore(!more)}>{more ? 'פחות' : 'כל הפרטים'}</Anchor>}
    </Box>
  );
}

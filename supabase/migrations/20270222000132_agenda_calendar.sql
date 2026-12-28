-- The agenda, the tasks and the team calendar, linked (decision 314).
--   Calendar → agenda: every timed event a person takes part in (or wrote, when it has no people) is
--     a line on their agenda for each of its dates in the coming week, at its hour and length. The
--     app opens repeating events into dates (web/src/lib/calendar.ts) and hands them to
--     app.agenda_sync_calendar, which adds, moves and removes the person's own lines. An event moved
--     or cancelled moves or removes the open line; a line the person deleted does not come back; an
--     hour the person changed on their agenda stays theirs (time_set).
--   Working hours: each employee's week (and single days that differ) is seen by all staff, and the
--     common free time keeps to everyone's hours. The day plan that the calendar makes from the
--     agenda stays private: only planned_at, the hour the person pinned a line to, is stored.
--   Tasks → calendar: an event may name the task it was set for (task_id), and the task shows it.
-- Ticking a calendar line off changes nothing in the calendar.

alter table app.agenda_items drop constraint agenda_items_source_kind_check;
alter table app.agenda_items add constraint agenda_items_source_kind_check
  check (source_kind in ('manual', 'task', 'chat', 'note', 'calendar'));
-- For a calendar line: the date of the event it stands for (source_id is the event).
alter table app.agenda_items add column occurs_on date;
alter table app.agenda_items add constraint agenda_items_calendar_date
  check ((source_kind = 'calendar') = (occurs_on is not null));
-- The person moved the hour of a calendar line on their agenda: the event no longer moves it.
alter table app.agenda_items add column time_set boolean not null default false;
-- The hour the person pinned the line to in their day plan (not a deadline, not a meeting).
alter table app.agenda_items add column planned_at timestamptz;
create unique index agenda_items_calendar_once on app.agenda_items (user_id, source_id, occurs_on) where source_kind = 'calendar';

-- Calendar lines the person deleted, so that the date is not added again.
create table app.agenda_calendar_skips (
  user_id    uuid not null references auth.users on delete cascade,
  event_id   uuid not null references app.calendar_events on delete cascade,
  occurs_on  date not null,
  created_at timestamptz not null default now(),
  primary key (user_id, event_id, occurs_on)
);
alter table app.agenda_calendar_skips enable row level security;
create policy own on app.agenda_calendar_skips for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy require_mfa on app.agenda_calendar_skips as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, delete on app.agenda_calendar_skips to authenticated;

-- The task an event was set for ("לקבוע ביומן" on a task).
alter table app.calendar_events add column task_id uuid references app.office_tasks on delete set null;
create index on app.calendar_events (task_id) where task_id is not null;

-- ---- Working hours ---------------------------------------------------------------------------

-- A usual week: one row per working weekday (0 = Sunday). A weekday with no row is not a work day.
create table app.work_hours (
  user_id  uuid not null references auth.users on delete cascade,
  weekday  smallint not null check (weekday between 0 and 6),
  starts   time not null,
  ends     time not null,
  primary key (user_id, weekday),
  check (ends > starts)
);
-- A single date that differs: other hours, or (both null) not working.
create table app.work_hours_days (
  user_id  uuid not null references auth.users on delete cascade,
  day      date not null,
  starts   time,
  ends     time,
  note     text check (length(note) <= 200),
  primary key (user_id, day),
  check ((starts is null) = (ends is null)),
  check (ends is null or ends > starts)
);

alter table app.work_hours enable row level security;
create policy staff_read on app.work_hours for select to authenticated using (app.is_staff());
create policy own_write on app.work_hours for all to authenticated
  using (app.is_staff() and (user_id = auth.uid() or app.is_admin()))
  with check (app.is_staff() and (user_id = auth.uid() or app.is_admin()) and app.is_staff_user(user_id));
create policy require_mfa on app.work_hours as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.work_hours to authenticated;

alter table app.work_hours_days enable row level security;
create policy staff_read on app.work_hours_days for select to authenticated using (app.is_staff());
create policy own_write on app.work_hours_days for all to authenticated
  using (app.is_staff() and (user_id = auth.uid() or app.is_admin()))
  with check (app.is_staff() and (user_id = auth.uid() or app.is_admin()) and app.is_staff_user(user_id));
create policy require_mfa on app.work_hours_days as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.work_hours_days to authenticated;

-- ---- The person's own changes ----------------------------------------------------------------

create or replace function app.agenda_mark_own() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.source_kind = 'task' and not app.agenda_syncing() then
    if new.priority is distinct from old.priority then new.priority_set := true; end if;
    if new.title is distinct from old.title then new.title_set := true; end if;
  end if;
  if new.source_kind = 'calendar' and not app.agenda_syncing() then
    if new.due_at is distinct from old.due_at or new.estimate_minutes is distinct from old.estimate_minutes then new.time_set := true; end if;
    if new.title is distinct from old.title then new.title_set := true; end if;
  end if;
  return new;
end $$;

create or replace function app.agenda_skip() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.source_kind = 'task' and old.source_id is not null and not app.agenda_syncing() then
      insert into app.agenda_task_skips (user_id, task_id) select old.user_id, old.source_id
        where exists (select 1 from app.office_tasks where id = old.source_id) on conflict do nothing;
    end if;
    if old.source_kind = 'calendar' and not app.agenda_syncing() then
      insert into app.agenda_calendar_skips (user_id, event_id, occurs_on) select old.user_id, old.source_id, old.occurs_on
        where exists (select 1 from app.calendar_events where id = old.source_id) on conflict do nothing;
    end if;
    return old;
  end if;
  if new.source_kind = 'task' and not app.agenda_syncing() then
    delete from app.agenda_task_skips where user_id = new.user_id and task_id = new.source_id;
  end if;
  return new;
end $$;

-- ---- Calendar → agenda -----------------------------------------------------------------------

-- The dates handed in by the app that really are the person's: events they may see and take part
-- in, timed, not absences, starting within the range.
create function app.agenda_calendar_wanted(me uuid, p_from timestamptz, p_to timestamptz, p_dates jsonb)
returns table (event_id uuid, occurs_on date, starts_at timestamptz, ends_at timestamptz, title text, details text)
language sql stable set search_path = '' as $$
  select distinct on (d.event_id, d.occurs_on) d.event_id, d.occurs_on, d.starts_at, d.ends_at, e.title, e.details
  from jsonb_to_recordset(coalesce(p_dates, '[]')) as d(event_id uuid, occurs_on date, starts_at timestamptz, ends_at timestamptz)
  join app.calendar_events e on e.id = d.event_id
  where not e.all_day and e.kind <> 'absence' and d.ends_at > d.starts_at
    and d.starts_at >= p_from and d.starts_at < p_to
    and (exists (select 1 from app.calendar_event_people p where p.event_id = e.id and p.user_id = me)
         or (e.created_by = me and not exists (select 1 from app.calendar_event_people p where p.event_id = e.id)))
$$;
revoke all on function app.agenda_calendar_wanted(uuid, timestamptz, timestamptz, jsonb) from public;
grant execute on function app.agenda_calendar_wanted(uuid, timestamptz, timestamptz, jsonb) to authenticated;

-- The signed-in person's calendar lines from p_from to p_to, made to match p_dates: a JSON array of
-- {event_id, occurs_on, starts_at, ends_at}, the dates the app opened from the events they are in.
-- Only events the person may see and takes part in count (row-level security, security invoker).
-- Returns how many lines were added, moved and removed.
create function app.agenda_sync_calendar(p_from timestamptz, p_to timestamptz, p_dates jsonb)
returns jsonb
language plpgsql set search_path = '' as $$
declare
  me uuid := auth.uid();
  prev text := coalesce(current_setting('app.agenda_sync', true), '');
  added int := 0; moved int := 0; removed int := 0; n int;
begin
  if me is null or not app.is_staff() then return '{"added":0,"moved":0,"removed":0}'; end if;
  perform set_config('app.agenda_sync', 'on', true);

  -- Open lines in the range whose date is gone (moved out, cancelled, deleted, or no longer mine).
  delete from app.agenda_items a
  where a.user_id = me and a.source_kind = 'calendar' and a.done_at is null
    and a.due_at >= p_from and a.due_at < p_to
    and not exists (select 1 from app.agenda_calendar_wanted(me, p_from, p_to, p_dates) w where w.event_id = a.source_id and w.occurs_on = a.occurs_on);
  get diagnostics removed = row_count;
  -- Lines of events that were deleted altogether (wherever their hour).
  delete from app.agenda_items a
  where a.user_id = me and a.source_kind = 'calendar' and a.done_at is null
    and not exists (select 1 from app.calendar_events e where e.id = a.source_id);
  get diagnostics n = row_count; removed := removed + n;

  -- Moved, renamed or a new length: follow, unless the person set it themselves.
  update app.agenda_items a set
      due_at = case when a.time_set then a.due_at else w.starts_at end,
      estimate_minutes = case when a.time_set then a.estimate_minutes
                              else least(1440, greatest(1, round(extract(epoch from w.ends_at - w.starts_at) / 60)::int)) end,
      title = case when a.title_set then a.title else left(w.title, 500) end,
      source_label = left(w.title, 300)
  from app.agenda_calendar_wanted(me, p_from, p_to, p_dates) w
  where a.user_id = me and a.source_kind = 'calendar' and a.source_id = w.event_id and a.occurs_on = w.occurs_on
    and ((not a.time_set and (a.due_at is distinct from w.starts_at
          or a.estimate_minutes is distinct from least(1440, greatest(1, round(extract(epoch from w.ends_at - w.starts_at) / 60)::int))))
         or (not a.title_set and a.title is distinct from left(w.title, 500)));
  get diagnostics moved = row_count;

  insert into app.agenda_items (user_id, title, details, due_at, fixed_time, estimate_minutes, source_kind, source_id, occurs_on, source_label, source_path)
  select me, left(w.title, 500), left(w.details, 5000), w.starts_at, true,
         least(1440, greatest(1, round(extract(epoch from w.ends_at - w.starts_at) / 60)::int)),
         'calendar', w.event_id, w.occurs_on, left(w.title, 300),
         '/calendar?e=' || w.event_id || '&d=' || to_char(w.occurs_on, 'YYYY-MM-DD')
  from app.agenda_calendar_wanted(me, p_from, p_to, p_dates) w
  where not exists (select 1 from app.agenda_items a where a.user_id = me and a.source_kind = 'calendar' and a.source_id = w.event_id and a.occurs_on = w.occurs_on)
    and not exists (select 1 from app.agenda_calendar_skips s where s.user_id = me and s.event_id = w.event_id and s.occurs_on = w.occurs_on);
  get diagnostics added = row_count;

  perform set_config('app.agenda_sync', prev, true);
  return jsonb_build_object('added', added, 'moved', moved, 'removed', removed);
end $$;
revoke all on function app.agenda_sync_calendar(timestamptz, timestamptz, jsonb) from public;
grant execute on function app.agenda_sync_calendar(timestamptz, timestamptz, jsonb) to authenticated;

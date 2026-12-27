-- The agenda and the tasks card, linked (decision 310).
--   Tasks → agenda: every open office task assigned to an employee is a line on their agenda,
--     from when it is opened or passed to them; closing or reopening the task ticks the line off or
--     opens it again; passing it to someone else moves the line; a new priority or subject follows,
--     unless the person changed it on their agenda.
--   Agenda → task: ticking a line off closes the task ("סומן כטופל מסדר היום" in its history),
--     unticking reopens it, "התחלתי" moves it to "בטיפול". Only with the person's own rights on the
--     task (row-level security), so nobody closes a task they may not change.
--   A line the person deleted does not come back for the same task.
-- The task's status is the source of truth; the last action wins. What is the person's own on the
-- agenda (the hour, the estimate, the notes, the minutes worked) is never written by the task.

alter table app.agenda_items add column priority_set boolean not null default false;   -- the person chose it on the agenda
alter table app.agenda_items add column title_set boolean not null default false;      -- the person renamed the line

-- Lines the person deleted, so that the task is not pulled in again.
create table app.agenda_task_skips (
  user_id    uuid not null references auth.users on delete cascade,
  task_id    uuid not null references app.office_tasks on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, task_id)
);
alter table app.agenda_task_skips enable row level security;
create policy own on app.agenda_task_skips for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy require_mfa on app.agenda_task_skips as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, delete on app.agenda_task_skips to authenticated;

-- A change made by the sync itself (not by the person) is marked for this transaction, so that the
-- triggers below do not answer each other and a removed line is not taken for a deletion.
create function app.agenda_syncing() returns boolean
language sql stable set search_path = '' as $$ select coalesce(current_setting('app.agenda_sync', true), '') = 'on' $$;

create function app.agenda_user_is_staff(u uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app.profiles p where p.user_id = u and p.client_party_id is null
                 and (p.is_admin or p.is_management or exists (select 1 from app.user_country_roles r where r.user_id = u)))
$$;
revoke all on function app.agenda_user_is_staff(uuid) from public;

-- One task onto one person's agenda, unless it is there already, done, or was deleted by them.
create function app.agenda_pull_task(p_user uuid, p_task uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare t record; prev text := coalesce(current_setting('app.agenda_sync', true), '');
begin
  select id, subject, priority, status into t from app.office_tasks where id = p_task;
  if t.id is null or t.status = 'done' or not app.agenda_user_is_staff(p_user) then return; end if;
  if exists (select 1 from app.agenda_items where user_id = p_user and source_kind = 'task' and source_id = p_task)
     or exists (select 1 from app.agenda_task_skips where user_id = p_user and task_id = p_task) then return; end if;
  perform set_config('app.agenda_sync', 'on', true);
  insert into app.agenda_items (user_id, title, priority, source_kind, source_id, source_label, source_path)
    values (p_user, left(t.subject, 500), t.priority, 'task', t.id, left(t.subject, 300), '/tasks?task=' || t.id);
  perform set_config('app.agenda_sync', prev, true);
end $$;
revoke all on function app.agenda_pull_task(uuid, uuid) from public;

-- Assigned → pulled in; no longer assigned → its open lines leave that agenda.
create function app.agenda_on_assignee() returns trigger
language plpgsql security definer set search_path = '' as $$
declare prev text := coalesce(current_setting('app.agenda_sync', true), '');
begin
  if tg_op = 'INSERT' then
    if new.user_id is not null then perform app.agenda_pull_task(new.user_id, new.task_id); end if;
    return new;
  end if;
  if old.user_id is not null then
    perform set_config('app.agenda_sync', 'on', true);
    delete from app.agenda_items where user_id = old.user_id and source_kind = 'task' and source_id = old.task_id and done_at is null;
    perform set_config('app.agenda_sync', prev, true);
  end if;
  return old;
end $$;
create trigger agenda_sync after insert or delete on app.office_task_assignees for each row execute function app.agenda_on_assignee();

-- The task changed: its status, priority and subject follow onto the agendas.
create function app.agenda_on_task() returns trigger
language plpgsql security definer set search_path = '' as $$
declare prev text := coalesce(current_setting('app.agenda_sync', true), '');
begin
  if app.agenda_syncing() and new.status is not distinct from old.status then return new; end if;
  perform set_config('app.agenda_sync', 'on', true);
  if new.status = 'done' and old.status <> 'done' then
    update app.agenda_items set done_at = now() where source_kind = 'task' and source_id = new.id and done_at is null;
  elsif old.status = 'done' and new.status <> 'done' then
    -- Reopened: the lines of whoever it is with open again; a missing line comes back.
    update app.agenda_items a set done_at = null where a.source_kind = 'task' and a.source_id = new.id and a.done_at is not null
      and exists (select 1 from app.office_task_assignees s where s.task_id = new.id and s.user_id = a.user_id);
    perform app.agenda_pull_task(s.user_id, new.id) from app.office_task_assignees s where s.task_id = new.id and s.user_id is not null;
  end if;
  if new.priority is distinct from old.priority then
    update app.agenda_items set priority = new.priority where source_kind = 'task' and source_id = new.id and not priority_set;
  end if;
  if new.subject is distinct from old.subject then
    update app.agenda_items set source_label = left(new.subject, 300),
      title = case when title_set then title else left(new.subject, 500) end
      where source_kind = 'task' and source_id = new.id;
  end if;
  perform set_config('app.agenda_sync', prev, true);
  return new;
end $$;
create trigger agenda_sync after update of status, priority, subject on app.office_tasks for each row execute function app.agenda_on_task();

-- The person changed a line: what goes back to the task, and what is now theirs.
create function app.agenda_mark_own() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.source_kind = 'task' and not app.agenda_syncing() then
    if new.priority is distinct from old.priority then new.priority_set := true; end if;
    if new.title is distinct from old.title then new.title_set := true; end if;
  end if;
  return new;
end $$;
create trigger agenda_mark_own before update on app.agenda_items for each row execute function app.agenda_mark_own();

-- With the person's own rights (security invoker): a task they may not change is left alone.
create function app.agenda_to_task() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.source_kind <> 'task' or new.source_id is null or app.agenda_syncing() then return new; end if;
  perform set_config('app.agenda_via', 'on', true);
  if new.done_at is not null and old.done_at is null then
    update app.office_tasks set status = 'done' where id = new.source_id and status <> 'done';
  elsif new.done_at is null and old.done_at is not null then
    update app.office_tasks set status = 'in_progress' where id = new.source_id and status = 'done';
  elsif new.started_at is not null and old.started_at is null then
    update app.office_tasks set status = 'in_progress' where id = new.source_id and status = 'assigned';
  end if;
  perform set_config('app.agenda_via', '', true);
  return new;
end $$;
create trigger agenda_to_task after update of done_at, started_at on app.agenda_items for each row execute function app.agenda_to_task();

-- A status change made from the agenda says so in the task's history.
create function app.agenda_mark_event() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.kind = 'status' and coalesce(current_setting('app.agenda_via', true), '') = 'on' then
    new.data := coalesce(new.data, '{}'::jsonb) || '{"via": "agenda"}';
  end if;
  return new;
end $$;
create trigger agenda_mark_event before insert on app.office_task_events for each row execute function app.agenda_mark_event();

-- Deleted by the person: remembered, so the task is not pulled in again. Added again by hand: forgotten.
create function app.agenda_skip() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.source_kind = 'task' and old.source_id is not null and not app.agenda_syncing() then
      insert into app.agenda_task_skips (user_id, task_id) select old.user_id, old.source_id
        where exists (select 1 from app.office_tasks where id = old.source_id) on conflict do nothing;
    end if;
    return old;
  end if;
  if new.source_kind = 'task' and not app.agenda_syncing() then
    delete from app.agenda_task_skips where user_id = new.user_id and task_id = new.source_id;
  end if;
  return new;
end $$;
create trigger agenda_skip after insert or delete on app.agenda_items for each row execute function app.agenda_skip();

-- Once: the open tasks already with an employee.
select app.agenda_pull_task(s.user_id, s.task_id)
from app.office_task_assignees s join app.office_tasks t on t.id = s.task_id
where s.user_id is not null and t.status <> 'done';

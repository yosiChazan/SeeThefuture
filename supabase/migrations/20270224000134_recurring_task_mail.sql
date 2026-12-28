-- A recurring task can also send an e-mail (SPEC decision 320). On the day each of its tasks
-- opens, at the hour chosen (Israel time), the system mails it from the no-reply address to the
-- people chosen: the task's handlers, and anyone else in the system (a user, a client or a
-- contact with an e-mail). As with send-mail (decision 140), only to addresses the system knows.
--
-- How: spawn_recurring_tasks queues one row per recipient in app.task_mails; every 10 minutes
-- pg_cron calls the Edge Function task-mail, which sends the rows whose time has come and marks
-- them sent. Days the system catches up on (a recurring task started in the past) send nothing.
alter table app.office_task_series
  add column mail           boolean not null default false,
  add column mail_assignees boolean not null default true,              -- the task's handlers
  add column mail_users     uuid[]  not null default '{}',              -- and also these users
  add column mail_parties   uuid[]  not null default '{}',              -- and these clients / contacts
  add column mail_hour      int     not null default 8 check (mail_hour between 0 and 23),
  add column mail_subject   text check (mail_subject is null or length(mail_subject) <= 300),
  add column mail_body      text check (mail_body is null or length(mail_body) <= 20000);

create table app.task_mails (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references app.office_tasks on delete cascade,
  series_id   uuid references app.office_task_series on delete set null,
  user_id     uuid,
  party_id    uuid,
  to_email    text not null,
  to_name     text,
  subject     text not null,
  body        text not null,
  with_link   boolean not null default false,                          -- a user: a link to the task
  send_after  timestamptz not null,
  claimed_at  timestamptz,
  sent_at     timestamptz,
  tries       int not null default 0,
  error       text,
  created_at  timestamptz not null default now(),
  unique (task_id, to_email)
);
create index on app.task_mails (send_after) where sent_at is null;
alter table app.task_mails enable row level security;
create policy see on app.task_mails for select to authenticated using (app.is_staff() and app.can_see_office_task(task_id));
create policy require_mfa on app.task_mails as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null)
  with check (app.mfa_verified() or app.my_party_id() is not null);
grant select on app.task_mails to authenticated;
grant select, update on app.task_mails to service_role;

-- The mails of one task just opened from a recurring one.
create function app.queue_series_mail(s app.office_task_series, p_task uuid, p_on date, p_today date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  opens date := p_on - s.lead_days;
  subj text := coalesce(nullif(trim(s.mail_subject), ''), 'משימה: ' || s.subject);
  txt text := coalesce(nullif(trim(s.mail_body), ''), nullif(trim(s.body), ''), s.subject);
  due_at timestamptz;
begin
  if not s.mail or opens < p_today - 1 then return; end if;
  due_at := ((opens::timestamp + make_interval(hours => s.mail_hour)) at time zone 'Asia/Jerusalem');
  insert into app.task_mails (task_id, series_id, user_id, party_id, to_email, to_name, subject, body, with_link, send_after)
  select distinct on (lower(r.email)) p_task, s.id, r.user_id, r.party_id, lower(r.email), r.name, subj, txt, r.user_id is not null, due_at
  from (
    select u.id as user_id, null::uuid as party_id, u.email::text as email, p.display_name as name
    from auth.users u join app.profiles p on p.user_id = u.id
    where u.id = any (s.mail_users || case when s.mail_assignees then s.users else '{}' end)
    union all
    select null, x.id, x.email, x.display_name from app.parties x
    where x.id = any (s.mail_parties || case when s.mail_assignees then s.parties else '{}' end)
  ) r
  where r.email ~ '^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$'
  order by lower(r.email), r.user_id nulls last
  on conflict do nothing;
end $$;
revoke all on function app.queue_series_mail(app.office_task_series, uuid, date, date) from public;

-- As in migration 48, with the mails queued for each task opened.
create or replace function app.spawn_recurring_tasks(p_today date default (now() at time zone 'Asia/Jerusalem')::date) returns int
language plpgsql security definer set search_path = '' as $$
declare
  s app.office_task_series;
  d date;
  t uuid;
  l jsonb;
  n int := 0;
begin
  if auth.uid() is not null and not app.is_staff() then return 0; end if;
  for s in select * from app.office_task_series where active for update skip locked loop
    d := greatest(coalesce(s.last_spawned + 1, s.start_on), s.start_on);
    while d <= p_today + s.lead_days and (s.end_on is null or d <= s.end_on) and d < s.start_on + 3660 loop
      if app.series_on(s, d) then
        t := null;
        insert into app.office_tasks (created_by, subject, body, priority, category_id, trigger_id, series_id, occurrence_on)
        values (s.created_by, s.subject, s.body, s.priority, s.category_id, s.trigger_id, s.id, d)
        on conflict do nothing returning id into t;
        if t is not null then
          insert into app.office_task_assignees (task_id, user_id, created_by) select t, u, s.created_by from unnest(s.users) u
            where exists (select 1 from app.profiles p where p.user_id = u) on conflict do nothing;
          insert into app.office_task_assignees (task_id, party_id, created_by) select t, p, s.created_by from unnest(s.parties) p
            where exists (select 1 from app.parties x where x.id = p) on conflict do nothing;
          for l in select * from jsonb_array_elements(s.links) loop
            insert into app.office_task_links (task_id, kind, entity_id, country_code)
            values (t, l ->> 'kind', (l ->> 'entity_id')::uuid, l ->> 'country_code') on conflict do nothing;
          end loop;
          perform app.queue_series_mail(s, t, d, p_today);
          n := n + 1;
        end if;
        update app.office_task_series set last_spawned = d where id = s.id;
      end if;
      d := d + 1;
    end loop;
  end loop;
  return n;
end $$;
revoke all on function app.spawn_recurring_tasks(date) from public;
grant execute on function app.spawn_recurring_tasks(date) to authenticated;

-- For task-mail (service role): the mails whose time has come, each taken by one call only
-- (a call that died leaves them free again after 10 minutes). Three tries, then left with its error.
create function app.task_mails_due(p_limit int default 40) returns setof app.task_mails
language sql security definer set search_path = '' as $$
  update app.task_mails m set claimed_at = now(), tries = m.tries + 1
  where m.id in (select id from app.task_mails where sent_at is null and tries < 3 and send_after <= now()
                   and send_after > now() - interval '3 days' and (claimed_at is null or claimed_at < now() - interval '10 minutes')
                 order by send_after limit p_limit for update skip locked)
  returning m.*
$$;
create function app.task_mail_done(p_id uuid, p_error text default null) returns void
language sql security definer set search_path = '' as $$
  update app.task_mails set sent_at = case when p_error is null then now() end, error = p_error, claimed_at = null where id = p_id;
$$;
revoke all on function app.task_mails_due(int) from public;
revoke all on function app.task_mail_done(uuid, text) from public;
grant execute on function app.task_mails_due(int) to service_role;
grant execute on function app.task_mail_done(uuid, text) to service_role;

-- Every 10 minutes. The function only sends what is queued, so calling it needs no secret.
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('task-mail', '*/10 * * * *',
    $cmd$select net.http_post(url := 'https://oqvanprfxsdonzldgtnq.supabase.co/functions/v1/task-mail', body := '{}'::jsonb, headers := '{"Content-Type": "application/json"}'::jsonb)$cmd$);
exception when others then
  raise notice 'pg_cron not available: %', sqlerrm;
end $$;

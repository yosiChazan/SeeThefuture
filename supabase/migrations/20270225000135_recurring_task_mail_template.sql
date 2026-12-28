-- A recurring task's e-mail is the same mail as a task sent by hand (SPEC decision 321):
-- "שלום <name>, <author> העביר/ה אליך משימה: ...", the priority and trigger, the task's text and
-- the link to it. The free subject and body of decision 320 go; the queue keeps what the mail
-- needs and the function task-mail writes it with the same words as the app (template.ts).
alter table app.office_task_series drop column mail_subject, drop column mail_body;

alter table app.task_mails drop column with_link,
  alter column body drop not null,
  add column from_name     text,
  add column priority      text not null default 'medium',
  add column trigger_label text;
comment on column app.task_mails.subject is 'the task''s subject';
comment on column app.task_mails.body is 'the task''s text';

create or replace function app.queue_series_mail(s app.office_task_series, p_task uuid, p_on date, p_today date) returns void
language plpgsql security definer set search_path = '' as $$
declare
  opens date := p_on - s.lead_days;
  due_at timestamptz;
begin
  if not s.mail or opens < p_today - 1 then return; end if;
  due_at := ((opens::timestamp + make_interval(hours => s.mail_hour)) at time zone 'Asia/Jerusalem');
  insert into app.task_mails (task_id, series_id, user_id, party_id, to_email, to_name, subject, body, from_name, priority, trigger_label, send_after)
  select distinct on (lower(r.email)) p_task, s.id, r.user_id, r.party_id, lower(r.email), r.name, s.subject, s.body,
         (select display_name from app.profiles where user_id = s.created_by), s.priority,
         (select label from app.task_triggers where id = s.trigger_id), due_at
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

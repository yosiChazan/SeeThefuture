-- The team calendar ("יומן צוות", decision 308): one calendar that every employee sees, with
-- the office's meetings, the syncs between employees (a weekly sync is one row that repeats),
-- absences (a day off, a trip) and anything else on a date. Each event has the employees who
-- take part in it; the app finds the hours when chosen employees are all free.
-- Unlike the personal agenda (decision 294), everything here is seen by all staff.
-- Whoever wrote an event (or an admin) changes it, deletes it, or cancels one of its dates.
create table app.calendar_events (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (length(trim(title)) between 1 and 300),
  details      text check (length(details) <= 5000),
  kind         text not null default 'meeting' check (kind in ('meeting', 'sync', 'absence', 'other')),
  location     text check (length(location) <= 500),          -- a room, an address or a video link
  starts_at    timestamptz not null,
  ends_at      timestamptz not null,
  -- All day: starts_at is midnight of the first day and ends_at midnight after the last one.
  all_day      boolean not null default false,
  repeat       text not null default 'none' check (repeat in ('none', 'daily', 'weekly', 'biweekly', 'monthly')),
  repeat_until date,                                           -- the last date it may occur on; null = no end
  created_by   uuid default auth.uid() references auth.users on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (ends_at > starts_at),
  check (repeat <> 'none' or repeat_until is null),
  check (repeat_until is null or repeat_until >= starts_at::date)
);
create index on app.calendar_events (starts_at);

-- Who takes part.
create table app.calendar_event_people (
  event_id uuid not null references app.calendar_events on delete cascade,
  user_id  uuid not null references auth.users on delete cascade,
  primary key (event_id, user_id)
);
create index on app.calendar_event_people (user_id);

-- A date of a repeating event that does not happen ("no sync this week"), by its start date.
create table app.calendar_event_skips (
  event_id   uuid not null references app.calendar_events on delete cascade,
  occurs_on  date not null,
  primary key (event_id, occurs_on)
);

create function app.calendar_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger touch before update on app.calendar_events for each row execute function app.calendar_touch();

-- The author does not change, and only the author (or an admin) changes an event.
create function app.calendar_author_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.created_by is distinct from old.created_by and not app.is_admin() then
    raise exception 'the author of an event does not change' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger author_only before update on app.calendar_events for each row execute function app.calendar_author_only();

-- May the signed-in user change this event (its author or an admin)?
create function app.can_edit_calendar_event(p_event uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_staff() and (app.is_admin()
    or exists (select 1 from app.calendar_events e where e.id = p_event and e.created_by = auth.uid()))
$$;
revoke all on function app.can_edit_calendar_event(uuid) from public;
grant execute on function app.can_edit_calendar_event(uuid) to authenticated;

-- Is this user an employee (or management), not a client user? Only they take part in events.
create function app.is_staff_user(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from app.profiles p where p.user_id = p_user and p.client_party_id is null
    and (p.is_admin or p.is_management or exists (select 1 from app.user_country_roles r where r.user_id = p_user)))
$$;
revoke all on function app.is_staff_user(uuid) from public;
grant execute on function app.is_staff_user(uuid) to authenticated;

alter table app.calendar_events enable row level security;
create policy staff_read on app.calendar_events for select to authenticated using (app.is_staff());
create policy staff_add on app.calendar_events for insert to authenticated
  with check (app.is_staff() and created_by = auth.uid());
create policy author_update on app.calendar_events for update to authenticated
  using (app.is_staff() and (created_by = auth.uid() or app.is_admin()))
  with check (app.is_staff());
create policy author_delete on app.calendar_events for delete to authenticated
  using (app.is_staff() and (created_by = auth.uid() or app.is_admin()));
create policy require_mfa on app.calendar_events as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.calendar_events to authenticated;

alter table app.calendar_event_people enable row level security;
create policy staff_read on app.calendar_event_people for select to authenticated using (app.is_staff());
create policy author_write on app.calendar_event_people for all to authenticated
  using (app.can_edit_calendar_event(event_id))
  with check (app.can_edit_calendar_event(event_id) and app.is_staff_user(user_id));
create policy require_mfa on app.calendar_event_people as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.calendar_event_people to authenticated;

alter table app.calendar_event_skips enable row level security;
create policy staff_read on app.calendar_event_skips for select to authenticated using (app.is_staff());
create policy author_write on app.calendar_event_skips for all to authenticated
  using (app.can_edit_calendar_event(event_id)) with check (app.can_edit_calendar_event(event_id));
create policy require_mfa on app.calendar_event_skips as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.calendar_event_skips to authenticated;

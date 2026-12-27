-- The team bot (decision 309): employees and local managers write about an apartment to the
-- office's WhatsApp number, and a fixed menu (no AI, no guessing) asks which client and which
-- apartment it is about. Everything lands in the team log ("יומן הצוות"), filtered in the app by
-- employee, client, apartment and dates. A trial: the bot answers only numbers listed in
-- app.team_bot_members, so clients never meet it.

-- Who may talk to the bot: a phone, the employee (app user) it acts for, and, for a local
-- manager, their contact card (their apartments come from app.management_agreements).
create table app.team_bot_members (
  phone      text primary key check (phone ~ '^\+[0-9]{8,15}$'),
  name       text not null check (length(trim(name)) between 1 and 100),
  user_id    uuid references app.profiles on delete set null,
  party_id   uuid references app.parties on delete set null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
alter table app.team_bot_members enable row level security;
create policy staff_read on app.team_bot_members for select to authenticated using (app.is_staff());
create policy admin_write on app.team_bot_members for all to authenticated using (app.is_admin()) with check (app.is_admin());
create policy require_mfa on app.team_bot_members as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.team_bot_members to authenticated;
grant select on app.team_bot_members to service_role;

-- A short code per apartment (B17): "B17 the boiler broke" is saved with no menu.
alter table app.properties add column short_code text unique
  check (short_code ~ '^[A-Z]{1,3}[0-9]{1,4}$');

-- The log. A row without a client is waiting for its apartment (the writer has not chosen yet).
create table app.team_log (
  id             uuid primary key default gen_random_uuid(),
  created_at     timestamptz not null default now(),
  source         text not null check (source in ('whatsapp', 'system')),
  author_user_id uuid references auth.users on delete set null,
  author_phone   text,
  author_name    text not null,
  body           text check (length(body) <= 5000),
  media_path     text,                                   -- in the bucket "whatsapp"
  media_kind     text,
  message_id     uuid references app.messages on delete set null,
  party_id       uuid references app.parties,
  property_id    uuid references app.properties,         -- null with a client = general, for the client
  country_code   char(2) references app.countries,
  assigned_at    timestamptz,                            -- null = waiting for its apartment
  reply_to       uuid references app.team_log on delete set null,
  done_at        timestamptz,
  done_by        uuid references auth.users on delete set null,
  check (body is not null or media_path is not null),
  check (property_id is null or party_id is not null)
);
create index on app.team_log (created_at desc);
create index on app.team_log (party_id, created_at desc);
create index on app.team_log (property_id, created_at desc);
alter table app.team_log enable row level security;
create policy staff_read on app.team_log for select to authenticated
  using (app.is_staff() and (country_code is null or app.can_read_country(country_code)));
create policy staff_reply on app.team_log for insert to authenticated
  with check (app.is_staff() and source = 'system' and author_user_id = auth.uid()
              and (country_code is null or app.can_edit_country(country_code)));
create policy staff_update on app.team_log for update to authenticated
  using (app.is_staff() and (country_code is null or app.can_edit_country(country_code)))
  with check (app.is_staff() and (country_code is null or app.can_edit_country(country_code)));
create policy admin_delete on app.team_log for delete to authenticated using (app.is_admin());
create policy require_mfa on app.team_log as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.team_log to authenticated;
grant select, insert, update on app.team_log to service_role;

-- Where each phone is in the menu. Only the bot (service role) reads it.
create table app.team_bot_state (
  phone            text primary key references app.team_bot_members on delete cascade,
  step             text not null default 'idle',
  pending          uuid[] not null default '{}',      -- team_log rows waiting for the choice
  options          jsonb not null default '{}',       -- what the last menu's choices stand for
  last_party_id    uuid references app.parties on delete set null,
  last_property_id uuid references app.properties on delete set null,
  last_at          timestamptz,
  updated_at       timestamptz not null default now()
);
alter table app.team_bot_state enable row level security;
grant select, insert, update, delete on app.team_bot_state to service_role;

-- The bot's own messages in the inbox.
alter table app.messages drop constraint messages_origin_check;
alter table app.messages add constraint messages_origin_check check (origin in ('api', 'app', 'history', 'ai', 'bot'));

-- ---------------------------------------------------------------------------
-- Look-ups for the bot, with the permissions of the employee it acts for.
-- ---------------------------------------------------------------------------

-- The countries an employee reads (all, for management and admin).
create function app.team_bot_countries(p_user uuid) returns setof char(2)
language sql stable security definer set search_path = '' as $$
  select c.code from app.countries c
  where exists (select 1 from app.profiles p where p.user_id = p_user and (p.is_admin or p.is_management))
     or exists (select 1 from app.user_country_roles r where r.user_id = p_user and r.country_code = c.code)
$$;

-- An apartment as people say it: "Calea Victoriei 12, דירה 4 · בוקרשט".
create function app.team_bot_label(p_property uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(b.address, ''), b.name) || ', דירה ' || p.unit_no || ' · ' || c.name_he
  from app.properties p join app.buildings b on b.id = p.building_id join app.cities c on c.id = b.city_id
  where p.id = p_property
$$;

-- The client of an apartment today: its owner with the largest share.
create function app.team_bot_owner(p_property uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select o.party_id from app.ownerships o
  where o.property_id = p_property and o.valid_from <= current_date and (o.valid_to is null or o.valid_to >= current_date)
  order by o.share_pct desc, o.valid_from limit 1
$$;

-- Apartments of a client, or managed by a manager, or with a code, that the employee may read.
create function app.team_bot_properties(p_user uuid, p_party uuid, p_manager uuid, p_code text)
returns table (property_id uuid, short_code text, label text, city text, party_id uuid, party_name text, country_code char(2))
language sql stable security definer set search_path = '' as $$
  select p.id, p.short_code, app.team_bot_label(p.id), c.name_he, w.id, w.display_name, p.country_code
  from app.properties p
  join app.buildings b on b.id = p.building_id
  join app.cities c on c.id = b.city_id
  left join app.parties w on w.id = app.team_bot_owner(p.id)
  where p.country_code in (select app.team_bot_countries(p_user))
    and (p_party is null or exists (select 1 from app.ownerships o where o.property_id = p.id and o.party_id = p_party
                                     and o.valid_from <= current_date and (o.valid_to is null or o.valid_to >= current_date)))
    and (p_manager is null or exists (select 1 from app.management_agreements m where m.property_id = p.id and m.manager_party_id = p_manager
                                       and m.valid_from <= current_date and (m.valid_to is null or m.valid_to >= current_date)))
    and (p_code is null or p.short_code = upper(p_code))
  order by c.name_he, b.name, p.unit_no
  limit 200
$$;

-- Clients whose name has these letters (a plain search, as in the app), with how many apartments.
create function app.team_bot_clients(p_user uuid, p_q text)
returns table (party_id uuid, name text, apartments int)
language sql stable security definer set search_path = '' as $$
  select w.id, w.display_name, count(distinct o.property_id)::int
  from app.parties w
  join app.ownerships o on o.party_id = w.id and o.valid_from <= current_date and (o.valid_to is null or o.valid_to >= current_date)
  join app.properties p on p.id = o.property_id
  where length(trim(coalesce(p_q, ''))) >= 2
    and (w.display_name ilike '%' || trim(p_q) || '%' or w.legal_name ilike '%' || trim(p_q) || '%')
    and p.country_code in (select app.team_bot_countries(p_user))
  group by w.id, w.display_name
  order by w.display_name
  limit 11
$$;

revoke all on function app.team_bot_countries(uuid) from public;
revoke all on function app.team_bot_label(uuid) from public;
revoke all on function app.team_bot_owner(uuid) from public;
revoke all on function app.team_bot_properties(uuid, uuid, uuid, text) from public;
revoke all on function app.team_bot_clients(uuid, text) from public;
grant execute on function app.team_bot_countries(uuid) to service_role;
grant execute on function app.team_bot_label(uuid) to service_role;
grant execute on function app.team_bot_owner(uuid) to service_role;
grant execute on function app.team_bot_properties(uuid, uuid, uuid, text) to service_role;
grant execute on function app.team_bot_clients(uuid, text) to service_role;

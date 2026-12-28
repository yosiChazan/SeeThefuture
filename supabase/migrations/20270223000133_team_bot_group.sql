-- The team bot works like a WhatsApp group per client (decision 318): a line saved on a client goes
-- to every bot member whose employee may see that client, except the writer, with the writer's
-- name, the client and the apartment. A reply to that message (WhatsApp's swipe-to-reply) is saved
-- on the same client and apartment and goes to everyone the same way.

-- Each message the bot sent for a line: a reply to it is a reply to that line.
create table app.team_bot_notices (
  wa_message_id text primary key,
  log_id        uuid not null references app.team_log on delete cascade,
  phone         text not null,
  created_at    timestamptz not null default now()
);
alter table app.team_bot_notices enable row level security;
create policy require_mfa on app.team_bot_notices as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.team_bot_notices to service_role;

-- Who gets a line: active members whose employee may see the client (and the apartment, if any).
create function app.team_bot_audience(p_party uuid, p_property uuid)
returns table (phone text, name text, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select m.phone, m.name, m.user_id
  from app.team_bot_members m
  where m.active and m.user_id is not null
    and exists (select 1 from app.team_bot_pairs(m.user_id) p
                where p.party_id = p_party and (p_property is null or p.property_id = p_property))
$$;
revoke all on function app.team_bot_audience(uuid, uuid) from public;
grant execute on function app.team_bot_audience(uuid, uuid) to service_role;

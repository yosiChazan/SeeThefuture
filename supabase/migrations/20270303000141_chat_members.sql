-- The people of an apartment's conversation (SPEC decision 332): added by hand, like members of a
-- WhatsApp group. Only they get its lines from the team bot (no longer everyone who may see the
-- client). A general line on a client (no apartment) goes to the members of any of the client's
-- current apartments. A member still has to be allowed to see the apartment (decision 319).
create table app.chat_members (
  property_id uuid not null references app.properties on delete cascade,
  user_id     uuid not null references app.profiles on delete cascade,
  added_by    uuid references auth.users on delete set null default auth.uid(),
  created_at  timestamptz not null default now(),
  primary key (property_id, user_id)
);
create index on app.chat_members (user_id);
alter table app.chat_members enable row level security;
create policy staff_read on app.chat_members for select to authenticated
  using (app.is_staff() and app.can_read_country((select p.country_code from app.properties p where p.id = property_id)));
create policy editor_write on app.chat_members for insert to authenticated
  with check (app.is_staff() and app.can_edit_country((select p.country_code from app.properties p where p.id = property_id)));
create policy editor_delete on app.chat_members for delete to authenticated
  using (app.is_staff() and app.can_edit_country((select p.country_code from app.properties p where p.id = property_id)));
create policy require_mfa on app.chat_members as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, delete on app.chat_members to authenticated;
grant select on app.chat_members to service_role;

-- Who gets a line: the active bot members whose user is in the conversation.
create or replace function app.team_bot_audience(p_party uuid, p_property uuid)
returns table (phone text, name text, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select m.phone, m.name, m.user_id
  from app.team_bot_members m
  where m.active and m.user_id is not null
    and exists (select 1 from app.chat_members c
                where c.user_id = m.user_id
                  and (c.property_id = p_property
                       or (p_property is null and exists (select 1 from app.ownerships o where o.property_id = c.property_id and o.party_id = p_party
                                                          and (o.valid_to is null or o.valid_to > current_date)))))
    and exists (select 1 from app.team_bot_pairs(m.user_id) p
                where p.party_id = p_party and (p_property is null or p.property_id = p_property))
$$;

-- The people of a conversation, for its tab: name, and whether WhatsApp reaches them (a bot number).
drop function app.property_chat_members(uuid);
create function app.property_chat_members(p_property uuid)
returns table (user_id uuid, name text, on_whatsapp boolean)
language sql stable security definer set search_path = '' as $$
  select c.user_id, pr.display_name,
         exists (select 1 from app.team_bot_members m where m.user_id = c.user_id and m.active)
  from app.chat_members c
  join app.profiles pr on pr.user_id = c.user_id
  join app.properties p on p.id = c.property_id
  where c.property_id = p_property and app.is_staff() and app.mfa_verified() and app.can_read_country(p.country_code)
  order by pr.display_name
$$;
revoke all on function app.property_chat_members(uuid) from public;
grant execute on function app.property_chat_members(uuid) to authenticated;

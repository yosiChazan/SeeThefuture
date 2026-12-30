-- Who is in an apartment's conversation (SPEC decision 331): the team-bot members who get its
-- lines in WhatsApp (decision 319), for the apartment's current owners. Names only, for staff who
-- may read the apartment's country, after their second factor.
create function app.property_chat_members(p_property uuid)
returns table (name text, user_id uuid)
language sql stable security definer set search_path = '' as $$
  select distinct a.name, a.user_id
  from app.properties p
  join app.ownerships o on o.property_id = p.id and (o.valid_to is null or o.valid_to > current_date)
  cross join lateral app.team_bot_audience(o.party_id, p.id) a
  where p.id = p_property and app.is_staff() and app.mfa_verified() and app.can_read_country(p.country_code)
  order by a.name
$$;
revoke all on function app.property_chat_members(uuid) from public;
grant execute on function app.property_chat_members(uuid) to authenticated;

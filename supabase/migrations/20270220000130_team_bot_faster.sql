-- The team bot, faster (decision 311). The bot now runs inside whatsapp-webhook (no second
-- function to wake), reads every apartment the employee may see in one call and builds the
-- ready lists from it (recent apartments, by city, by client), and the webhook is kept warm.

-- All the employee's apartments in one call: there are about 210, so the old limit (200) is lifted.
create or replace function app.team_bot_properties(p_user uuid, p_party uuid, p_manager uuid, p_code text)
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
  limit 2000
$$;

-- How long each answer took, to see where the time goes: received (by the webhook), the
-- message's own time, and when the bot's answer went out.
alter table app.team_bot_state add column timing jsonb;

-- Keep the webhook awake: a request every minute, so a message does not wait for it to start.
-- Skipped where pg_cron or pg_net is missing.
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('whatsapp-webhook-warm', '* * * * *',
    $cmd$select net.http_get(url := 'https://oqvanprfxsdonzldgtnq.supabase.co/functions/v1/whatsapp-webhook?warm=1')$cmd$);
exception when others then
  raise notice 'pg_cron not available: %', sqlerrm;
end $$;

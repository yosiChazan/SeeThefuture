-- The team bot's search window (decision 312): the bot's first answer carries a button that
-- opens a page in WhatsApp's browser, where the writer types a client's name, the list narrows as
-- they type (in the page, without waiting for the server), and one tap on an apartment files what
-- was waiting. The page needs no sign-in: it carries a personal link, good for 30 minutes and for
-- that member's waiting lines only. whatsapp-webhook (kept awake) serves it: GET/POST ?pick=<token>.
alter table app.team_bot_state
  add column pick_token   text unique,
  add column pick_expires timestamptz;

-- Every client with each apartment they own today (any share), in the employee's countries.
create function app.team_bot_pairs(p_user uuid)
returns table (party_id uuid, party_name text, property_id uuid, short_code text, label text, city text, country_code char(2))
language sql stable security definer set search_path = '' as $$
  select w.id, w.display_name, p.id, p.short_code, app.team_bot_label(p.id), c.name_he, p.country_code
  from app.ownerships o
  join app.parties w on w.id = o.party_id
  join app.properties p on p.id = o.property_id
  join app.buildings b on b.id = p.building_id
  join app.cities c on c.id = b.city_id
  where o.valid_from <= current_date and (o.valid_to is null or o.valid_to >= current_date)
    and p.country_code in (select app.team_bot_countries(p_user))
  order by w.display_name, c.name_he, b.name, p.unit_no
  limit 5000
$$;
revoke all on function app.team_bot_pairs(uuid) from public;
grant execute on function app.team_bot_pairs(uuid) to service_role;

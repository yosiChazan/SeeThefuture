-- Ofir's box (SPEC decision 219): the money of the Bucharest apartments he runs, in lei and euro,
-- held by him. Like Gershon's, it is filled by itself from his approved reports (manager cash held
-- by its holder); what he hands over is entered in it.
insert into app.cash_boxes (name, country_code, holder_party_id, position)
select 'קופת אופיר', 'RO', id, 30 from app.parties where id = '432a5db0-4735-40de-a8cf-82793cbdafe8'   -- אופיר צווירן ניהול דירות בוקרשט
on conflict (name) do nothing;

-- A task or question can be about a city or a project too (SPEC decision 213), as it can be about
-- a client, a property, a contact or a country. entity_id is the city's or the project's id.
alter table app.office_task_links drop constraint office_task_links_kind_check;
alter table app.office_task_links add constraint office_task_links_kind_check
  check (kind in ('client', 'property', 'contact', 'country', 'city', 'project'));

-- Notes on an apartment or a client's card (decision 239): short sticky notes by the office,
-- each with who wrote it and when, a colour, and pinned on top if wanted. Staff only: a client
-- never sees them. An apartment's note belongs to its country; a client's to no country, read by
-- all staff. Its author edits or removes it, or an admin.
create table app.entity_notes (
  id           uuid primary key default gen_random_uuid(),
  entity_type  text not null check (entity_type in ('property', 'party')),
  entity_id    uuid not null,
  country_code char(2),
  body         text not null check (length(trim(body)) between 1 and 5000),
  color        text not null default 'yellow' check (color in ('yellow', 'blue', 'green', 'pink', 'gray')),
  pinned       boolean not null default false,
  created_by   uuid not null default auth.uid() references auth.users,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz
);
create index on app.entity_notes (entity_type, entity_id);
alter table app.entity_notes enable row level security;
create policy staff_read on app.entity_notes for select to authenticated
  using (app.is_staff() and (country_code is null or app.can_read_country(country_code)));
create policy staff_insert on app.entity_notes for insert to authenticated
  with check (app.is_staff() and created_by = auth.uid() and (country_code is null or app.can_edit_country(country_code)));
create policy author_update on app.entity_notes for update to authenticated
  using (created_by = auth.uid() or app.is_admin()) with check (created_by = auth.uid() or app.is_admin());
create policy author_delete on app.entity_notes for delete to authenticated
  using (created_by = auth.uid() or app.is_admin());
create policy require_mfa on app.entity_notes as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.entity_notes to authenticated;

-- Files of a country's Drive ZIP that were not uploaded (decision 245), each with its whole path,
-- why, and from which ZIP: left out on purpose (bank details, passwords, cards, system files),
-- failed, or already in the country (the same content). Seen in the documents inbox of the
-- country. A file that is uploaded later is marked resolved. One row per country, path and reason.
create table app.doc_upload_skips (
  id           uuid primary key default gen_random_uuid(),
  country_code char(2) not null,
  path         text not null,
  reason       text not null check (reason in ('blocked', 'failed', 'same')),
  detail       text,
  zip_name     text,
  created_by   uuid default auth.uid() references auth.users,
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  unique (country_code, path, reason)
);
alter table app.doc_upload_skips enable row level security;
create policy staff_read on app.doc_upload_skips for select to authenticated using (app.is_staff() and app.can_read_country(country_code));
create policy staff_write on app.doc_upload_skips for all to authenticated using (app.can_edit_country(country_code)) with check (app.can_edit_country(country_code));
create policy require_mfa on app.doc_upload_skips as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.doc_upload_skips to authenticated;

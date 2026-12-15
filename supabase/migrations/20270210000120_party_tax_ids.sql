-- A client's tax numbers, one per country (decision 287): NIF in Romania, AFM in Greece, the
-- personal tax number in Georgia and Ukraine. Same access as the client: staff read, editors
-- (any country) and admins write, a client sees their own.
create table app.party_tax_ids (
  party_id      uuid not null references app.parties on delete cascade,
  country_code  char(2) not null references app.countries,
  tax_id        text not null check (length(trim(tax_id)) between 3 and 30),
  updated_at    timestamptz not null default now(),
  primary key (party_id, country_code)
);

alter table app.party_tax_ids enable row level security;
create policy staff_read on app.party_tax_ids for select to authenticated using (app.is_staff());
create policy client_read on app.party_tax_ids for select to authenticated using (party_id = app.my_party_id());
create policy staff_write on app.party_tax_ids for all to authenticated
  using (app.is_admin() or exists (select 1 from app.user_country_roles where user_id = auth.uid() and level in ('editor', 'finance')))
  with check (app.is_admin() or exists (select 1 from app.user_country_roles where user_id = auth.uid() and level in ('editor', 'finance')));
create policy require_mfa on app.party_tax_ids as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null)
  with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.party_tax_ids to authenticated;

create trigger audit after insert or update or delete on app.party_tax_ids
  for each row execute function app.audit();

-- The single number so far came from the Ukraine Airtable ("VAT NUMBER", 10 digits): Ukraine.
insert into app.party_tax_ids (party_id, country_code, tax_id)
  select id, 'UA', trim(tax_id) from app.parties where length(trim(coalesce(tax_id, ''))) >= 3;
-- parties.tax_id stays for now, unused by the app, so the site keeps working until this branch
-- is deployed; a later migration drops it.
comment on column app.parties.tax_id is 'Replaced by app.party_tax_ids (decision 287); drop later.';

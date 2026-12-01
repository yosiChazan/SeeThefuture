-- The documents inbox (SPEC decision 218): a country's Drive is uploaded whole, folders and all,
-- into an inbox; its files are seen, previewed and opened there, and given to a client or a
-- property whenever someone knows where they belong. An inbox file is an ordinary document of
-- entity_type 'inbox' (entity_id: the country's inbox, below), sensitive until it is given, so
-- the same rules guard it; giving it changes the row, never the file. Folders are the paths kept
-- in source ("folder:<path>"); an empty folder made by hand is a row of doc_folders.
-- Every document now keeps its content's MD5, so the same file is not uploaded twice.

alter table app.documents drop constraint documents_entity_type_check;
alter table app.documents add constraint documents_entity_type_check
  check (entity_type in ('property', 'party', 'lease', 'deal', 'transaction', 'import_batch', 'inbox'));
alter table app.documents add column content_md5 text;
create index on app.documents (country_code, content_md5);
create index on app.documents (entity_type, country_code) where entity_type = 'inbox';

-- What is already stored: the MD5 of a file is its storage eTag (uploaded in one piece).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    update app.documents d set content_md5 = replace(o.metadata ->> 'eTag', '"', '')
      from storage.objects o
     where o.bucket_id = 'documents' and o.name = d.storage_path and d.content_md5 is null
       and (o.metadata ->> 'eTag') !~ '-';
  end if;
end $$;

-- The inbox of each country, as an entity id.
create function app.inbox_id(p_country char(2)) returns uuid language sql immutable as $$
  select ('00000000-0000-4000-8000-00000000' || lpad(to_hex(ascii(substr(p_country, 1, 1)) * 256 + ascii(substr(p_country, 2, 1))), 4, '0'))::uuid
$$;

create table app.doc_folders (
  id            uuid primary key default gen_random_uuid(),
  country_code  char(2) not null references app.countries,
  entity_type   text not null check (entity_type in ('inbox', 'party', 'property')),
  entity_id     uuid not null,
  path          text not null check (length(trim(path)) > 0),
  created_by    uuid default auth.uid(),
  created_at    timestamptz not null default now(),
  unique (entity_type, entity_id, path)
);
alter table app.doc_folders enable row level security;
create policy staff_read on app.doc_folders for select to authenticated using (app.is_staff() and app.can_read_country(country_code));
create policy staff_write on app.doc_folders for all to authenticated using (app.can_edit_country(country_code)) with check (app.can_edit_country(country_code));
create policy require_mfa on app.doc_folders as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.doc_folders to authenticated;

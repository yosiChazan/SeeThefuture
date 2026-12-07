-- Files in folders and in one category each (decision 268), on property and client cards.
-- folder: where the file sits on its card, as a path ("רכישה/חוזים"); empty is the top. The
-- category stays doc_type, one per file. The categories the office adds are kept apart for
-- properties and for clients (file_categories.applies_to). A card's empty folders are rows of
-- doc_folders; a client's have no country.
alter table app.documents add column folder text
  check (folder is null or (length(folder) between 1 and 500 and folder !~ '(^/|/$|//)'));

-- Files that came from a folder keep its path: the source's path without the file name.
update app.documents set folder = nullif(regexp_replace(substr(source, 8), '/[^/]*$', ''), substr(source, 8))
 where entity_type in ('party', 'property') and source like 'folder:%/%' and folder is null;

alter table app.file_categories add column applies_to text not null default 'property' check (applies_to in ('property', 'party'));

alter table app.doc_folders alter column country_code drop not null;
drop policy staff_read on app.doc_folders;
drop policy staff_write on app.doc_folders;
create policy staff_read on app.doc_folders for select to authenticated
  using (app.is_staff() and (country_code is null or app.can_read_country(country_code)));
create policy staff_write on app.doc_folders for all to authenticated
  using (case when country_code is null then app.is_staff() and entity_type = 'party' else app.can_edit_country(country_code) end)
  with check (case when country_code is null then app.is_staff() and entity_type = 'party' else app.can_edit_country(country_code) end);

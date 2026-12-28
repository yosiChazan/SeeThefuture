-- The conversation of an apartment (SPEC decision 322): its team-log lines, shown as a chat in a
-- tab of the apartment's card. The chat of the client's old WhatsApp group can be imported there
-- from the ZIP that WhatsApp's "export chat" makes. Imported lines have source 'import', keep the
-- sender's name as written in the group and the time it was sent, and carry who imported them.
-- import_key is a stable id per message, so importing the same file again adds nothing.
alter table app.team_log drop constraint team_log_source_check;
alter table app.team_log add constraint team_log_source_check check (source in ('whatsapp', 'system', 'import'));
alter table app.team_log add column import_key text unique;
alter table app.team_log add column imported_by uuid references auth.users on delete set null;
alter table app.team_log add constraint team_log_import_check
  check ((source = 'import') = (import_key is not null));

create policy staff_import on app.team_log for insert to authenticated
  with check (app.is_staff() and source = 'import' and imported_by = auth.uid() and author_user_id is null
              and property_id is not null and country_code is not null and app.can_edit_country(country_code));

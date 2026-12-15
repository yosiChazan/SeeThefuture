-- A project is a record of its own, like a client (decision 284): its card holds the project's
-- documents. They are ordinary rows in app.documents, in the project's country, so the
-- existing country and sensitive-flag policies guard them, and the files sit at
-- "<country>/project/<project id>/<file>" like every other document.
alter table app.documents drop constraint documents_entity_type_check;
alter table app.documents add constraint documents_entity_type_check
  check (entity_type in ('property', 'party', 'lease', 'deal', 'transaction', 'import_batch', 'inbox', 'project'));

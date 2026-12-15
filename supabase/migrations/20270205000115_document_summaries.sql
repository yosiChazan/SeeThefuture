-- The AI summary of a document is kept with it (decision 281), so it is made once and the button
-- shows that one is ready. One summary per document, replaced by "summarize again"; gone with the
-- document. Whoever may see the document sees its summary (the subquery runs under their own
-- row-level security on app.documents, so a sensitive document's summary stays as guarded as the
-- file). Only the function document-ai writes it, with the service key.
create table app.document_summaries (
  document_id uuid primary key references app.documents on delete cascade,
  kind        text,
  summary     text not null,
  data_table  jsonb,
  model       text,
  created_by  uuid references auth.users,
  created_at  timestamptz not null default now()
);
alter table app.document_summaries enable row level security;
create policy read_with_document on app.document_summaries for select to authenticated
  using (exists (select 1 from app.documents d where d.id = document_id));
create policy require_mfa on app.document_summaries as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
revoke all on app.document_summaries from authenticated;
grant select on app.document_summaries to authenticated;
grant select, insert, update on app.document_summaries to service_role;

-- An item bought again for the same apartment (decision 328). A manager sometimes asks for money
-- for an item (a mattress, a boiler) that was already bought for that apartment a year ago. When
-- a manager's report is reviewed, the function repeat-items compares each expense row with the
-- posted expenses of the same apartment in the last 3 years and keeps what it found here; the
-- review shows a warning on the row. It never blocks the approval.
--
-- Whoever may see the report's rows sees its warnings (the subquery runs under their own row-level
-- security on app.import_rows). Only the function writes, with the service key, after reading the
-- rows and the history with the caller's own rights.

create table app.repeat_checks (
  batch_id    uuid primary key references app.import_batches on delete cascade,
  checked_at  timestamptz not null default now(),
  checked_by  uuid references auth.users,
  rows_checked int not null default 0
);
alter table app.repeat_checks enable row level security;
create policy read_with_batch on app.repeat_checks for select to authenticated
  using (exists (select 1 from app.import_batches b where b.id = batch_id));
create policy require_mfa on app.repeat_checks as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
revoke all on app.repeat_checks from authenticated;
grant select on app.repeat_checks to authenticated;
grant select, insert, update, delete on app.repeat_checks to service_role;

create table app.repeat_warnings (
  id              uuid primary key default gen_random_uuid(),
  row_id          uuid not null references app.import_rows on delete cascade,
  transaction_id  uuid not null references app.transactions on delete cascade,
  item            text not null check (length(trim(item)) between 1 and 80),   -- the item, in Hebrew
  created_at      timestamptz not null default now(),
  unique (row_id, transaction_id)
);
create index on app.repeat_warnings (row_id);
alter table app.repeat_warnings enable row level security;
create policy read_with_row on app.repeat_warnings for select to authenticated
  using (exists (select 1 from app.import_rows r where r.id = row_id));
create policy require_mfa on app.repeat_warnings as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
revoke all on app.repeat_warnings from authenticated;
grant select on app.repeat_warnings to authenticated;
grant select, insert, update, delete on app.repeat_warnings to service_role;

-- Its calls are counted like every AI call (decision 265).
alter table app.ai_calls drop constraint ai_calls_kind_check;
alter table app.ai_calls add constraint ai_calls_kind_check check (kind in (
  'chat_summary', 'chat_reply', 'chat_question', 'task_summary', 'task_question',
  'document_summary', 'document_question', 'agenda_propose', 'agenda_plan', 'ask_ai', 'repeat_items'));

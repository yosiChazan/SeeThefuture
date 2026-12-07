-- Every call the system makes to the AI (decision 265): what for, who asked (none for the AI's
-- own replies to clients), on which chat or task, the model and the tokens. Written by the
-- functions with the service key; read by admins in Settings. Nothing of the content is kept.
create table app.ai_calls (
  id            uuid primary key default gen_random_uuid(),
  at            timestamptz not null default now(),
  kind          text not null check (kind in ('chat_summary', 'chat_reply', 'chat_question', 'task_summary', 'task_question')),
  user_id       uuid references auth.users,
  ref_id        uuid,
  model         text,
  input_tokens  int not null default 0,
  output_tokens int not null default 0,
  cache_tokens  int not null default 0
);
create index on app.ai_calls (at);
alter table app.ai_calls enable row level security;
create policy admin_read on app.ai_calls for select to authenticated using (app.is_admin());
create policy require_mfa on app.ai_calls as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select on app.ai_calls to authenticated;

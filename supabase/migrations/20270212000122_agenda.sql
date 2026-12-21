-- A personal agenda ("סדר יום", decision 294): every employee's own checklist of what to do
-- next. Lines are added by hand, from an office task, a WhatsApp chat or a note (with the AI
-- proposing the line and the person approving it). A line may be set for an hour (a meeting) or
-- have a deadline; the app ranks the open lines so that a timed one rises as its hour comes
-- closer, measured against how long the person's lines take on average (started → done).
-- Only its owner sees or changes a line: not management, not an admin.
create table app.agenda_items (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null default auth.uid() references auth.users on delete cascade,
  title            text not null check (length(trim(title)) between 1 and 500),
  details          text check (length(details) <= 5000),
  due_at           timestamptz,
  -- true: an appointment at due_at (a meeting, a call); false: due_at is a deadline.
  fixed_time       boolean not null default false,
  estimate_minutes int check (estimate_minutes between 1 and 1440),
  priority         text not null default 'medium' check (priority in ('low', 'medium', 'high')),
  -- Where the line came from, with a link back to it.
  source_kind      text not null default 'manual' check (source_kind in ('manual', 'task', 'chat', 'note')),
  source_id        uuid,
  source_label     text check (length(source_label) <= 300),
  source_path      text check (source_path like '/%' and length(source_path) <= 300),   -- where it opens in the app
  started_at       timestamptz,
  done_at          timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check (fixed_time = false or due_at is not null),
  check (source_kind = 'manual' or source_id is not null),
  check (done_at is null or started_at is null or done_at >= started_at)
);
create index on app.agenda_items (user_id, done_at);

create function app.agenda_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
create trigger touch before update on app.agenda_items for each row execute function app.agenda_touch();

alter table app.agenda_items enable row level security;
create policy own on app.agenda_items for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and app.is_staff());
create policy require_mfa on app.agenda_items as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.agenda_items to authenticated;

-- The AI that proposes a line and suggests what to do now is counted like every AI call (decision 265).
alter table app.ai_calls drop constraint ai_calls_kind_check;
alter table app.ai_calls add constraint ai_calls_kind_check check (kind in (
  'chat_summary', 'chat_reply', 'chat_question', 'task_summary', 'task_question',
  'document_summary', 'document_question', 'agenda_propose', 'agenda_plan'));

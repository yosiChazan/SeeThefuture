-- The AI window on every screen (decision 304): a staff member asks a question in words, and the
-- AI answers from the data by writing read-only queries. Each query runs through app.ai_read with
-- the caller's own rights, so row-level security decides what the AI sees: exactly what that
-- person could see in the app, nothing more.
--
-- Read only, three ways: the function is STABLE (PL/pgSQL refuses INSERT, UPDATE, DELETE and
-- data-changing CTEs inside it), it turns the whole transaction read-only before running the query
-- (so a function that writes, called from the query, fails too), and the query is wrapped as a
-- sub-select, so a second statement cannot be added. Secrets and identity numbers stay out:
-- the tables below are refused by name, and the integrations' tokens are admin-only anyway.
create function app.ai_read(q text, max_rows int default 200) returns jsonb
language plpgsql stable security invoker set search_path = app, public as $$
declare
  body text := regexp_replace(btrim(q), ';\s*$', '');
  out  jsonb;
begin
  if not (app.is_staff() and app.mfa_verified()) then
    raise exception 'staff only' using errcode = '42501';
  end if;
  if body = '' then raise exception 'empty query'; end if;
  if position(';' in body) > 0 then raise exception 'one query only, without ";"'; end if;
  if body !~* '^\s*(select|with)\M' then raise exception 'only SELECT or WITH queries'; end if;
  if body ~* '\m(integrations|ext_tokens|email_mfa_sessions|party_identity)\M'
     or body ~* '\m(auth|storage|vault|net|cron|supabase_functions|extensions)\s*\.' then
    raise exception 'this table is not open to the AI';
  end if;
  perform set_config('transaction_read_only', 'on', true);
  execute format('select coalesce(jsonb_agg(to_jsonb(r)), ''[]''::jsonb) from (select * from (%s%s) q limit %s) r',
                 body, E'\n', least(greatest(coalesce(max_rows, 200), 1), 500) + 1)
    into out;
  return out;
end $$;
revoke all on function app.ai_read(text, int) from public, anon;
grant execute on function app.ai_read(text, int) to authenticated;

-- Its calls are counted like every AI call (decision 265).
alter table app.ai_calls drop constraint ai_calls_kind_check;
alter table app.ai_calls add constraint ai_calls_kind_check check (kind in (
  'chat_summary', 'chat_reply', 'chat_question', 'task_summary', 'task_question',
  'document_summary', 'document_question', 'agenda_propose', 'agenda_plan', 'ask_ai'));

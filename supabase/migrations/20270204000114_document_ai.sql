-- An AI summary of a stored document, and follow-up questions on it (decision 280): the calls
-- are counted like every other AI call (decision 265), under two new kinds.
alter table app.ai_calls drop constraint ai_calls_kind_check;
alter table app.ai_calls add constraint ai_calls_kind_check check (kind in (
  'chat_summary', 'chat_reply', 'chat_question', 'task_summary', 'task_question',
  'document_summary', 'document_question'));

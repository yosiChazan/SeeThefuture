-- A message edited or deleted in WhatsApp (decision 236): the original message takes the new text
-- (edited_at), or is marked deleted (deleted_at), instead of a message of its own.
alter table app.messages add column edited_at timestamptz, add column deleted_at timestamptz;

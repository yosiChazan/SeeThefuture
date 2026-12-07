-- Making a reply a separate branch (decision 261) changes where it sits (parent_id, data), which
-- the edit guard of a reply refuses. The guard lets that change through only from
-- app.set_reply_branch, which marks its own transaction; everything else stays as it was.
create or replace function app.office_task_event_edit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('app.reply_branch', true), '') <> 'on'
     and (new.task_id <> old.task_id or new.kind <> old.kind or new.parent_id is distinct from old.parent_id
          or new.created_by is distinct from old.created_by or new.created_at <> old.created_at
          or new.data is distinct from old.data and auth.uid() is not null) then
    raise exception 'only the text and the pictures of a reply can change';
  end if;
  if new.body is distinct from old.body or new.files is distinct from old.files then
    new.data := coalesce(old.data, '{}'::jsonb) || jsonb_build_object('edits',
      coalesce(old.data -> 'edits', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'at', now(), 'by', auth.uid(), 'body', old.body, 'files', to_jsonb(old.files))));
    new.edited_at := now();
  end if;
  return new;
end $$;

create or replace function app.set_reply_branch(p_event uuid, p_branch boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare e record; origin uuid;
begin
  select id, task_id, kind, parent_id, data, created_by into e from app.office_task_events where id = p_event;
  if e.id is null or e.kind <> 'reply' or not app.mfa_verified() or not app.can_see_office_task(e.task_id)
     or not (e.created_by = auth.uid() or app.is_admin()) then
    raise exception 'no such reply, or not allowed' using errcode = '42501';
  end if;
  perform set_config('app.reply_branch', 'on', true);   -- this transaction only
  if p_branch then
    if e.parent_id is not null then
      update app.office_task_events set parent_id = null, data = coalesce(data, '{}'::jsonb) || jsonb_build_object('branched_from', e.parent_id) where id = p_event;
    end if;
  else
    origin := nullif(e.data ->> 'branched_from', '')::uuid;
    if e.parent_id is null and origin is not null then
      if not exists (select 1 from app.office_task_events where id = origin and task_id = e.task_id and kind = 'reply') then
        raise exception 'the reply it came from is gone';
      end if;
      update app.office_task_events set parent_id = origin, data = data - 'branched_from' where id = p_event;
    end if;
  end if;
  perform set_config('app.reply_branch', '', true);
end $$;

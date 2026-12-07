-- A reply made a separate branch, or put back under the reply it came from (decision 261), when
-- it is edited: by its author or an admin, who sees the task. As a branch, it keeps where it came
-- from (data.branched_from), so it shows under that reply, marked.
create function app.set_reply_branch(p_event uuid, p_branch boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare e record; origin uuid;
begin
  select id, task_id, kind, parent_id, data, created_by into e from app.office_task_events where id = p_event;
  if e.id is null or e.kind <> 'reply' or not app.mfa_verified() or not app.can_see_office_task(e.task_id)
     or not (e.created_by = auth.uid() or app.is_admin()) then
    raise exception 'no such reply, or not allowed' using errcode = '42501';
  end if;
  if p_branch then
    if e.parent_id is null then return; end if;   -- already a branch of its own
    update app.office_task_events set parent_id = null, data = coalesce(data, '{}'::jsonb) || jsonb_build_object('branched_from', e.parent_id) where id = p_event;
  else
    origin := nullif(e.data ->> 'branched_from', '')::uuid;
    if e.parent_id is not null or origin is null then return; end if;
    if not exists (select 1 from app.office_task_events where id = origin and task_id = e.task_id and kind = 'reply') then
      raise exception 'the reply it came from is gone';
    end if;
    update app.office_task_events set parent_id = origin, data = data - 'branched_from' where id = p_event;
  end if;
end $$;
revoke all on function app.set_reply_branch(uuid, boolean) from public;
grant execute on function app.set_reply_branch(uuid, boolean) to authenticated;

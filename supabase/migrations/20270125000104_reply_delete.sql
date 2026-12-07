-- Deleting a reply (decision 263): its author, or an admin, who sees the task. What was written
-- under it goes with it; so an author deletes their reply only when nothing under it was written
-- by someone else, and an admin deletes any. "טופל" lines are deleted the same way.
create function app.reply_tree_mine(p_event uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  with recursive tree as (
    select id, created_by from app.office_task_events where id = p_event
    union all
    select e.id, e.created_by from app.office_task_events e join tree t on e.parent_id = t.id
  )
  select not exists (select 1 from tree where created_by is distinct from auth.uid())
$$;
revoke all on function app.reply_tree_mine(uuid) from public;
grant execute on function app.reply_tree_mine(uuid) to authenticated;

create policy remove on app.office_task_events for delete to authenticated using (
  kind in ('reply', 'resolve') and app.can_see_office_task(task_id)
  and (app.is_admin() or (created_by = auth.uid() and app.reply_tree_mine(id))));
grant delete on app.office_task_events to authenticated;

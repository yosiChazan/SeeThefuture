-- Sub-tasks (decision 259): a task inside a task, with its own subject, people, status, replies
-- and files. It shows inside its parent, and is closed on its own. A sub-task is made only by
-- someone who sees the parent; who sees the sub-task follows the usual rules of a task.
alter table app.office_tasks add column parent_id uuid references app.office_tasks on delete cascade;
create index on app.office_tasks (parent_id);

drop function app.create_office_task(uuid, text, text, text, uuid[], uuid[], jsonb, uuid, text);
create function app.create_office_task(p_trigger uuid, p_subject text, p_body text, p_priority text, p_users uuid[], p_parties uuid[], p_links jsonb,
                                       p_category uuid default null, p_kind text default 'task', p_parent uuid default null)
returns uuid language plpgsql set search_path = '' as $$
declare t uuid; l jsonb;
begin
  if p_parent is not null and not app.can_see_office_task(p_parent) then
    raise exception 'no such task, or not allowed' using errcode = '42501';
  end if;
  insert into app.office_tasks (trigger_id, subject, body, priority, category_id, kind, parent_id)
  values (p_trigger, trim(p_subject), nullif(trim(coalesce(p_body, '')), ''), coalesce(p_priority, 'medium'), p_category, coalesce(p_kind, 'task'), p_parent)
  returning id into t;
  insert into app.office_task_assignees (task_id, user_id) select t, u from unnest(coalesce(p_users, '{}')) u on conflict do nothing;
  insert into app.office_task_assignees (task_id, party_id) select t, p from unnest(coalesce(p_parties, '{}')) p on conflict do nothing;
  for l in select * from jsonb_array_elements(coalesce(p_links, '[]'::jsonb)) loop
    insert into app.office_task_links (task_id, kind, entity_id, country_code)
    values (t, l ->> 'kind', (l ->> 'entity_id')::uuid, l ->> 'country_code') on conflict do nothing;
  end loop;
  return t;
end $$;
revoke all on function app.create_office_task(uuid, text, text, text, uuid[], uuid[], jsonb, uuid, text, uuid) from public;
grant execute on function app.create_office_task(uuid, text, text, text, uuid[], uuid[], jsonb, uuid, text, uuid) to authenticated;

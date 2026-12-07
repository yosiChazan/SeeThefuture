-- A task may be deleted at any time, not only once done (decision 262): by whoever opened it,
-- management or an admin. Questions as before (decision 194).
drop policy remove on app.office_tasks;
create policy remove on app.office_tasks for delete to authenticated using (
  (kind <> 'question' and (app.is_management() or app.is_admin() or created_by = auth.uid()))
  or (kind = 'question' and (app.is_management() or app.office_task_mine(id))));

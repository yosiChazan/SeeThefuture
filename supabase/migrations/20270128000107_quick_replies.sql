-- Ready answers for the chats (decision 271): short texts the office writes into a reply within the
-- 24 hours (opening hours, bank details for rent…), with {שם} for the client's name. Not WhatsApp
-- templates: they are typed into the message and can be changed before sending. Staff read them;
-- editors (any country) or admins write them.
create table app.quick_replies (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (length(trim(title)) between 1 and 60),
  body       text not null check (length(trim(body)) between 1 and 4000),
  position   int not null default 0,
  created_by uuid default auth.uid() references auth.users,
  created_at timestamptz not null default now()
);
alter table app.quick_replies enable row level security;
create policy staff_read on app.quick_replies for select to authenticated using (app.is_staff());
create policy editors_write on app.quick_replies for all to authenticated
  using (app.is_admin() or exists (select 1 from app.user_country_roles r where r.user_id = auth.uid() and r.level in ('editor', 'finance')))
  with check (app.is_admin() or exists (select 1 from app.user_country_roles r where r.user_id = auth.uid() and r.level in ('editor', 'finance')));
create policy require_mfa on app.quick_replies as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.quick_replies to authenticated;

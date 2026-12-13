-- Property statuses are a list the office manages in Settings (decision 276), not a fixed enum.
-- Each status has a Hebrew label, a badge colour and a place in the order. "inactive" marks a
-- status that takes the property out of the active portfolio, like "sold": it is left out of the
-- statistics and of the completeness checks, and a client whose properties are all inactive is a
-- former client. The seven original statuses are "builtin": the app reads their codes (rented,
-- vacant, under construction...), so they can be renamed, recoloured and reordered but not
-- deleted. A status in use cannot be deleted either (the foreign key). New: "בוטל לפני התקשרות"
-- (cancelled before engagement), inactive.
create table app.property_statuses (
  code        text primary key default ('c_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12))
              check (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  label       text not null unique check (length(trim(label)) between 1 and 40),
  color       text not null default 'gray' check (color in
              ('gray', 'dark', 'red', 'pink', 'grape', 'violet', 'indigo', 'blue', 'cyan', 'teal', 'green', 'lime', 'yellow', 'orange')),
  position    int not null default 100,
  inactive    boolean not null default false,
  builtin     boolean not null default false,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid()
);
alter table app.property_statuses enable row level security;
create policy read on app.property_statuses for select to authenticated using (app.is_staff() or app.my_party_id() is not null);
create policy admin_write on app.property_statuses for all to authenticated using (app.is_admin()) with check (app.is_admin());
create policy require_mfa on app.property_statuses as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null)
  with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.property_statuses to authenticated;
create trigger audit after insert or update or delete on app.property_statuses for each row execute function app.audit();

-- The code and the builtin flag never change; a builtin status is never deleted, and the
-- statuses the app relies on keep their meaning (sold stays inactive, the rest active).
create function app.property_status_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.builtin then raise exception 'הסטטוס "%" מובנה במערכת ואי אפשר למחוק אותו', old.label; end if;
    return old;
  end if;
  if tg_op = 'UPDATE' then
    if new.code <> old.code or new.builtin <> old.builtin then raise exception 'אי אפשר לשנות את הקוד של סטטוס'; end if;
    if old.builtin and new.inactive <> old.inactive then raise exception 'הסטטוס "%" מובנה במערכת: אי אפשר לשנות אם הוא בתיק הפעיל', old.label; end if;
  elsif new.builtin then
    raise exception 'סטטוס חדש לא יכול להיות מובנה';
  end if;
  return new;
end $$;

insert into app.property_statuses (code, label, color, position, inactive, builtin) values
  ('under_construction', 'בבנייה',              'orange', 10, false, true),
  ('renovation',         'בתהליך שיפוץ וחיזוק', 'yellow', 20, false, true),
  ('vacant',             'פנוי',                'gray',   30, false, true),
  ('rented',             'מושכר',               'teal',   40, false, true),
  ('short_term',         'השכרה קצרה',          'blue',   50, false, true),
  ('owner_use',          'בשימוש הבעלים',       'grape',  60, false, true),
  ('sold',               'נמכר',                'dark',   70, true,  true);
insert into app.property_statuses (code, label, color, position, inactive) values
  ('cancelled', 'בוטל לפני התקשרות', 'red', 80, true);

-- The guard starts after the seed, so only the seed can add builtin statuses.
create trigger guard before insert or update or delete on app.property_statuses for each row execute function app.property_status_guard();

alter table app.properties alter column status drop default;
alter table app.properties alter column status type text using status::text;
alter table app.properties alter column status set default 'vacant';
alter table app.properties add constraint properties_status_fkey foreign key (status) references app.property_statuses (code);
drop type app.property_status;

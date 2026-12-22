-- Income and expense categories in Settings (SPEC decision 301). The categories of a movement
-- were a fixed enum; now they are rows of app.txn_categories, and an admin adds categories of
-- their own (name, income and/or expense, order), renames and orders any of them, and removes a
-- category of their own that no movement uses. The built-in categories keep their codes, which
-- the report adapters, the office fee, the cash boxes and the statistics rely on: their code,
-- and whether they are offered as income or expense, do not change.
--
-- transactions.category becomes text with a foreign key to the list. The enum type stays,
-- because the import functions still cast to it (only built-in categories come from reports).

create table app.txn_categories (
  code        text primary key default 'c_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)
              check (code ~ '^[a-z][a-z0-9_]{1,40}$'),
  label       text not null unique check (length(trim(label)) between 1 and 40),
  income      boolean not null default false,   -- offered when a movement is income
  expense     boolean not null default false,   -- offered when a movement is an expense
  builtin     boolean not null default false,
  position    int not null default 1000,
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid()
);
alter table app.txn_categories enable row level security;
create policy read on app.txn_categories for select to authenticated using (app.is_staff() or app.my_party_id() is not null);
create policy admin_insert on app.txn_categories for insert to authenticated with check (app.is_admin() and not builtin);
create policy admin_update on app.txn_categories for update to authenticated using (app.is_admin()) with check (app.is_admin());
create policy admin_delete on app.txn_categories for delete to authenticated using (app.is_admin() and not builtin);
create policy require_mfa on app.txn_categories as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null)
  with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, delete on app.txn_categories to authenticated;
grant update (label, income, expense, position) on app.txn_categories to authenticated;
create trigger audit after insert or update or delete on app.txn_categories for each row execute function app.audit();

-- A built-in category is only renamed and ordered.
create function app.txn_category_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.builtin and (new.income is distinct from old.income or new.expense is distinct from old.expense) then
    raise exception 'a built-in category is only renamed or moved' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger guard before update on app.txn_categories for each row execute function app.txn_category_guard();

insert into app.txn_categories (code, label, income, expense, builtin, position) values
  ('rent',                 'שכירות',          true,  false, true,  10),
  ('hotel_share',          'חלק המלון',       true,  false, true,  20),
  ('deposit',              'פיקדון',          true,  true,  true,  30),
  ('transfer',             'העברה',           false, true,  true,  40),
  ('mgmt_fee',             'דמי ניהול מנהל',  false, true,  true,  50),
  ('office_fee',           'דמי ניהול משרד',  false, true,  true,  60),
  ('utilities',            'חשבונות',         false, true,  true,  70),
  ('building_fees',        'הוצאות בניין',    false, true,  true,  80),
  ('repair',               'תיקונים',         false, true,  true,  90),
  ('legal_fees',           'שכ"ט עו"ד',       false, true,  true,  100),
  ('tax_withheld',         'מס במקור',        false, true,  true,  110),
  ('vat',                  'מע"מ',            false, true,  true,  120),
  ('brokerage',            'תיווך',           false, true,  true,  130),
  ('commission',           'עמלה',            false, true,  true,  140),
  ('other',                'אחר',             true,  true,  true,  900),
  -- Used by the system only, never offered in the forms.
  ('fx',                   'המרת מטבע',       false, false, true,  910),
  ('opening_balance',      'יתרת פתיחה',      false, false, true,  920),
  ('loan',                 'הלוואה',          false, false, true,  930),
  ('purchase_installment', 'תשלום רכישה',     false, false, true,  940),
  ('deal_fee',             'דמי עסקה',        false, false, true,  950);

-- Every enum value has a row (a value added later than this list would fail the key below).
do $$ begin
  if exists (select 1 from unnest(enum_range(null::app.txn_category)) v where v::text not in (select code from app.txn_categories)) then
    raise exception 'an enum category has no row in app.txn_categories';
  end if;
end $$;

-- The two views on transfers read the column, so they are made again around the change.
drop view app.owner_transfers;
drop view app.client_transfers;

alter table app.transactions alter column category type text using category::text;
alter table app.transactions add constraint transactions_category_fkey foreign key (category) references app.txn_categories (code) on update cascade;

create view app.owner_transfers with (security_invoker = true) as
select t.id as transaction_id, t.occurred_on, t.description, t.country_code, t.approved_at,
       e.amount, e.currency, a.beneficiary_party_id as owner_id, p.display_name as owner_name, e.property_id,
       c.confirmed_at, c.confirmed_by, c.note
from app.transactions t
join app.entries e on e.transaction_id = t.id and e.amount > 0
join app.accounts a on a.id = e.account_id and a.kind = 'client_bank'
join app.parties p on p.id = a.beneficiary_party_id
left join app.transfer_confirmations c on c.transaction_id = t.id
where t.category = 'transfer' and t.status = 'posted' and t.approved_at >= '2026-11-26';
grant select on app.owner_transfers to authenticated;

create view app.client_transfers with (security_invoker = true) as
select t.id as transaction_id, t.occurred_on, t.description, t.country_code,
       e.amount, e.currency, a.beneficiary_party_id as owner_id, p.display_name as owner_name, e.property_id,
       c.confirmed_at, c.method, c.bank_date, c.bank_ref, c.note
from app.transactions t
join app.entries e on e.transaction_id = t.id and e.amount > 0
join app.accounts a on a.id = e.account_id and a.kind = 'client_bank'
join app.parties p on p.id = a.beneficiary_party_id
left join app.transfer_confirmations c on c.transaction_id = t.id
where t.category = 'transfer' and t.status = 'posted';
grant select on app.client_transfers to authenticated;

-- Editing a movement takes any category of the list (the body is migration 90's).
drop function app.edit_manual_entry(uuid, date, date, app.txn_category, text, numeric, app.currency, app.account_kind, uuid);
create function app.edit_manual_entry(p_txn uuid, p_on date, p_period date, p_category text, p_description text,
                                      p_amount numeric, p_currency app.currency, p_kind app.account_kind, p_holder uuid)
returns uuid language plpgsql set search_path = '' as $$
declare
  t record;
  prop uuid;
  props int;
  n uuid;
  was numeric;
  x record;
begin
  select id, country_code, status, import_batch_id, created_by into t from app.transactions where id = p_txn;
  if not found then raise exception 'no such movement'; end if;
  if t.import_batch_id is not null and not (app.is_admin() and t.status = 'posted') then
    raise exception 'a movement from a report is changed by a new version of the report, or by an admin';
  end if;
  if exists (select 1 from app.cash_movements where transaction_id = p_txn) then raise exception 'a payment from a cash box is edited in the box'; end if;
  if not (t.created_by = auth.uid() or app.is_admin()) then
    raise exception 'only who recorded the movement, or an admin, edits it' using errcode = '42501';
  end if;
  if t.status = 'void' then raise exception 'the movement was voided'; end if;
  select count(distinct property_id), min(property_id::text)::uuid into props, prop from app.entries where transaction_id = p_txn;
  if props <> 1 then raise exception 'the movement is not of one property'; end if;
  select coalesce(sum(amount), 0) into was from app.entries where transaction_id = p_txn and account_id is not null;

  if t.status = 'draft' then
    delete from app.entries where transaction_id = p_txn;
    update app.transactions set occurred_on = p_on, period = p_period, category = p_category, description = p_description where id = p_txn;
    n := p_txn;
  else
    update app.transactions set status = 'void' where id = p_txn;
    insert into app.transactions (country_code, occurred_on, period, category, description, status, import_batch_id)
    values (t.country_code, p_on, p_period, p_category, p_description, 'draft', t.import_batch_id) returning id into n;
  end if;
  perform app.post_import_entry(n, prop, p_holder, t.country_code, p_on, jsonb_build_object(
    'amount', p_amount, 'currency', p_currency, 'memo', p_description,
    'account', jsonb_build_object('kind', p_kind, 'holder', case when p_holder is null then 'beneficiary' else 'source' end)));
  if n <> p_txn then
    for x in select external_party_id, property_id, amount, currency, fx_rate, memo from app.entries
             where transaction_id = p_txn and account_id is null and external_party_id is not null loop
      insert into app.entries (transaction_id, external_party_id, property_id, amount, currency, fx_rate, memo)
      values (n, x.external_party_id, x.property_id, case when was <> 0 then round(x.amount * abs(p_amount) / abs(was), 2) else x.amount end,
              case when x.currency = (select currency from app.entries where transaction_id = p_txn and account_id is not null limit 1) then p_currency else x.currency end,
              x.fx_rate, x.memo);
    end loop;
    perform app.relink_import(p_txn, n);
  end if;
  if t.status = 'posted' then update app.transactions set status = 'posted' where id = n; end if;
  return n;
end $$;
grant execute on function app.edit_manual_entry(uuid, date, date, text, text, numeric, app.currency, app.account_kind, uuid) to authenticated;

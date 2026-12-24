-- Loans from the office to clients (SPEC decision 305). The office lends a client money (Weissfisch:
-- to finish a renovation that Gershon does), and what Gershon later sends for that client goes back
-- to the office until the debt is paid.
--
-- A loan is two mirrored accounts of kind 'loan', moved together in every transaction:
--   the client's  "הלוואה מהמשרד": holder = the office, beneficiary = the client; negative = what the
--                 client still owes. It shows on the client's card, next to the client's money.
--   the office's  "הלוואה ל<client>": holder = the client, beneficiary = the office; positive = what
--                 the client still owes the office. It shows on the office's card.
-- So every transaction stays balanced, and neither side's money is counted twice.
--
-- Giving a loan (app.cash_loan_give, the office's box): out of the office's own account, into the
-- client's money where it was spent or sent (the client's bank, or the client's cash at a box's
-- holder), and the debt on both loan accounts. The office's box records the money that left it.
-- Repaying (app.cash_loan_repay): a part of a sum a manager sent us (like a client's part, decision
-- 114, converted first when the sum has a rate, decision 123), or straight in the office's box. Out of
-- the client's money, into the office's own account, and the debt goes down. Never more than the debt.

alter type app.account_kind add value if not exists 'loan';

alter table app.cash_movements drop constraint if exists cash_movements_kind_check;
alter table app.cash_movements add constraint cash_movements_kind_check
  check (kind in ('from_manager', 'to_office', 'to_client', 'office_fee', 'expense', 'income', 'transfer', 'other', 'loan', 'loan_repay'));

-- What a client owes the office in one currency (the office's side, positive), as the caller may see it.
-- plpgsql, not sql: the new enum value may not be parsed in the transaction that adds it.
create function app.loan_debt(p_client uuid, p_currency app.currency) returns numeric
language plpgsql stable set search_path = '' as $$
begin
  return (select coalesce(sum(e.amount), 0)
          from app.accounts a
          join app.entries e on e.account_id = a.id
          join app.transactions t on t.id = e.transaction_id and t.status = 'posted'
          where a.kind = 'loan' and a.beneficiary_party_id = app.office_party() and a.holder_party_id = p_client and a.currency = p_currency);
end $$;
grant execute on function app.loan_debt(uuid, app.currency) to authenticated;

-- Writes the four loan lines of one transaction: the debt on the client's side and on the office's.
-- p_amount > 0 lends, < 0 repays.
create function app.loan_entries(p_txn uuid, p_client uuid, p_amount numeric, p_currency app.currency, p_country char(2), p_property uuid, p_notes text)
returns void language plpgsql set search_path = '' as $$
declare office uuid := app.office_party();
begin
  insert into app.entries (transaction_id, account_id, property_id, amount, currency, memo) values
    (p_txn, app.account_for('loan', office, p_client, p_currency, p_country), p_property, -p_amount, p_currency, p_notes),
    (p_txn, app.account_for('loan', p_client, office, p_currency, p_country), p_property, p_amount, p_currency, p_notes);
end $$;

-- Lending (the office's box, admins). p_to_kind / p_to_holder: where the money goes, e.g. 'client_bank'
-- with the client as holder, or 'manager_cash' held by Gershon.
create function app.cash_loan_give(p_client uuid, p_amount numeric, p_currency app.currency, p_on date,
                                   p_to_kind app.account_kind, p_to_holder uuid, p_country char(2), p_property uuid, p_notes text)
returns uuid language plpgsql set search_path = '' as $$
declare
  office uuid := app.office_party();
  box uuid;
  name text;
  t uuid;
  m uuid;
begin
  select id into box from app.cash_boxes where is_office order by position limit 1;
  -- Who may not read the office's box does not see it either.
  if box is null or office is null then raise exception 'not allowed to write to the office box, or there is none' using errcode = '42501'; end if;
  if not app.can_write_box(box) then raise exception 'not allowed to write to the office box' using errcode = '42501'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'the amount must be positive'; end if;
  if p_client is null or p_client = office then raise exception 'choose a client'; end if;
  if p_to_kind not in ('client_bank', 'manager_cash', 'expense_pool', 'rent_pool', 'hotel_balance') then
    raise exception 'the loan goes to the client''s bank or to the client''s money held by someone';
  end if;
  select display_name into name from app.parties where id = p_client;
  insert into app.transactions (country_code, occurred_on, period, category, description, status)
  values (p_country, p_on, date_trunc('month', p_on)::date, 'loan', 'הלוואה מהמשרד ל' || name || coalesce(': ' || p_notes, ''), 'draft')
  returning id into t;
  insert into app.entries (transaction_id, account_id, property_id, amount, currency, memo) values
    (t, app.account_for('company', office, office, p_currency, p_country), null, -p_amount, p_currency, p_notes),
    (t, app.account_for(p_to_kind, coalesce(p_to_holder, p_client), p_client, p_currency, p_country), p_property, p_amount, p_currency, p_notes);
  perform app.loan_entries(t, p_client, p_amount, p_currency, p_country, p_property, p_notes);
  update app.transactions set status = 'posted' where id = t;
  insert into app.cash_movements (box_id, occurred_on, amount, currency, kind, party_id, property_id, notes, transaction_id)
  values (box, p_on, -p_amount, p_currency, 'loan', p_client, p_property, p_notes, t)
  returning id into m;
  return m;
end $$;
grant execute on function app.cash_loan_give(uuid, numeric, app.currency, date, app.account_kind, uuid, char, uuid, text) to authenticated;

-- Repaying. With p_parent: a part of a sum sent to us from p_box, out of the client's money held in
-- that box (p_from), converted first from the client's hryvnia when the sum has a rate (p_uah: the
-- hryvnia converted, by default the part at the rate). Without: straight into the office's box, out
-- of any money of the client's in the loan's currency (p_from).
create function app.cash_loan_repay(p_box uuid, p_from uuid, p_amount numeric, p_uah numeric, p_on date, p_notes text, p_parent uuid)
returns uuid language plpgsql set search_path = '' as $$
declare
  b app.cash_boxes;
  s app.cash_movements;
  a app.accounts;
  office uuid := app.office_party();
  cur app.currency;
  src uuid;
  loan app.accounts;
  name text;
  prop uuid;
  props int;
  uah numeric;
  fx uuid;
  t uuid;
  m uuid;
begin
  if not app.can_write_box(p_box) then raise exception 'not allowed to write to this box' using errcode = '42501'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'the amount must be positive'; end if;
  select * into b from app.cash_boxes where id = p_box;
  select * into a from app.accounts where id = p_from;
  if a.id is null or a.beneficiary_party_id = office or a.kind in ('loan', 'company') then raise exception 'choose the client''s money'; end if;
  src := a.id;
  cur := a.currency;
  if p_parent is not null then
    select * into s from app.cash_movements where id = p_parent and box_id = p_box and kind = 'to_office';
    if s.id is null then raise exception 'the part must belong to a sum sent to the office from this box'; end if;
    if not ((a.kind = 'manager_cash' and (a.holder_party_id = any (b.linked_manager_ids) or a.holder_party_id = b.holder_party_id))
            or (a.kind = 'rent_pool' and a.holder_party_id = b.holder_party_id)) then
      raise exception 'this account is not held in this box';
    end if;
    cur := s.currency::app.currency;
    if s.fx_rate is not null and a.currency <> cur then
      if a.currency <> 'UAH' or a.kind <> 'manager_cash' then raise exception 'this is not a client''s hryvnia held in this box'; end if;
      uah := round(coalesce(p_uah, p_amount * s.fx_rate), 2);
      if uah <= 0 then raise exception 'the hryvnia converted must be positive'; end if;
      src := app.account_for('manager_cash', a.holder_party_id, a.beneficiary_party_id, cur, a.country_code);
      select count(distinct property_id), min(property_id::text)::uuid into props, prop from app.entries where account_id = a.id and property_id is not null;
      insert into app.transactions (country_code, occurred_on, period, category, description, status)
      values (a.country_code, p_on, date_trunc('month', p_on)::date, 'fx',
              'המרה בשער ' || trim(to_char(s.fx_rate, 'FM999999990.0000')) || ' להחזר הלוואה מ' || b.name || coalesce(': ' || p_notes, ''), 'draft')
      returning id into fx;
      insert into app.entries (transaction_id, account_id, property_id, amount, currency, fx_rate, memo) values
        (fx, a.id, case when props = 1 then prop end, -uah, 'UAH', null, p_notes),
        (fx, src, case when props = 1 then prop end, round(uah / s.fx_rate, 2), cur, s.fx_rate, p_notes);
      update app.transactions set status = 'posted' where id = fx;
    elsif a.currency <> cur then
      raise exception 'the client''s money is in %, the sum in %', a.currency, cur;
    end if;
  elsif not b.is_office then
    raise exception 'a repayment outside a division is entered in the office''s box';
  end if;
  -- The debt: never repay more than is owed.
  if p_amount > app.loan_debt(a.beneficiary_party_id, cur) then
    raise exception 'the client owes the office only % %', app.loan_debt(a.beneficiary_party_id, cur), cur;
  end if;
  select * into loan from app.accounts
  where kind = 'loan' and holder_party_id = a.beneficiary_party_id and beneficiary_party_id = office and currency = cur and active
  order by created_at limit 1;
  select display_name into name from app.parties where id = a.beneficiary_party_id;
  select count(distinct property_id), min(property_id::text)::uuid into props, prop from app.entries where account_id = src and property_id is not null;
  if props <> 1 then prop := null; end if;
  insert into app.transactions (country_code, occurred_on, period, category, description, status)
  values (a.country_code, p_on, date_trunc('month', p_on)::date, 'transfer',
          'החזר הלוואה למשרד מ' || name || case when p_parent is not null then ' מ' || b.name else '' end || coalesce(': ' || p_notes, ''), 'draft')
  returning id into t;
  insert into app.entries (transaction_id, account_id, property_id, amount, currency, memo) values
    (t, src, prop, -p_amount, cur, p_notes),
    (t, app.account_for('company', office, office, cur, loan.country_code), null, p_amount, cur, p_notes);
  perform app.loan_entries(t, a.beneficiary_party_id, -p_amount, cur, loan.country_code, prop, p_notes);
  update app.transactions set status = 'posted' where id = t;
  insert into app.cash_movements (box_id, occurred_on, amount, currency, kind, party_id, notes, transaction_id, fx_transaction_id, parent_id)
  values (p_box, p_on, case when p_parent is null then p_amount else -p_amount end, cur, 'loan_repay', a.beneficiary_party_id, p_notes, t, fx, p_parent)
  returning id into m;
  return m;
end $$;
grant execute on function app.cash_loan_repay(uuid, uuid, numeric, numeric, date, text, uuid) to authenticated;

-- A repayment divided from a manager's sum also comes into the office's box, as its fees do (decision
-- 115): the copy is written by the database, and goes with the part.
create or replace function app.cash_mirror_office_fee() returns trigger
language plpgsql security definer set search_path = '' as $$
declare office uuid; src text;
begin
  if tg_op = 'DELETE' then return old; end if;   -- the copy goes by its foreign key
  if new.kind not in ('office_fee', 'loan_repay') or new.mirror_of is not null then return new; end if;
  select id into office from app.cash_boxes where is_office order by position limit 1;
  if office is null or office = new.box_id then return new; end if;
  select name into src from app.cash_boxes where id = new.box_id;
  if tg_op = 'INSERT' then
    insert into app.cash_movements (box_id, occurred_on, amount, currency, kind, party_id, party_name, notes, mirror_of)
    values (office, new.occurred_on, -new.amount, new.currency, case when new.kind = 'loan_repay' then 'loan_repay' else 'income' end,
            case when new.kind = 'loan_repay' then new.party_id end,
            case when new.kind = 'loan_repay' then null else 'עמלות מ' || src end, new.notes, new.id);
  else
    update app.cash_movements set occurred_on = new.occurred_on, amount = -new.amount, currency = new.currency, notes = new.notes
    where mirror_of = new.id;
  end if;
  return new;
end $$;
revoke all on function app.cash_mirror_office_fee() from public;

-- Removing a loan while some of it was repaid would leave the client owing less than nothing: remove
-- the repayments first. Otherwise as before (decision 123).
create or replace function app.cash_remove_movement(p_movement uuid) returns void
language plpgsql set search_path = '' as $$
declare ts uuid[]; m app.cash_movements;
begin
  select * into m from app.cash_movements where id = p_movement;
  if m.kind = 'loan' and m.transaction_id is not null
     and app.loan_debt(m.party_id, m.currency::app.currency) < -m.amount then
    raise exception 'part of this loan was repaid: remove the repayments first';
  end if;
  select array_agg(x) filter (where x is not null) into ts
  from app.cash_movements, unnest(array[transaction_id, fx_transaction_id]) x
  where id = p_movement or parent_id = p_movement;
  delete from app.cash_movements where id = p_movement;
  if not found then raise exception 'no such movement, or not allowed' using errcode = '42501'; end if;
  if ts is not null then
    update app.transactions set status = 'void' where id = any (ts) and status = 'posted';
    delete from app.transactions where id = any (ts) and status = 'draft';
  end if;
end $$;

-- A loan or a repayment is not edited: it is removed and entered again.
create or replace function app.cash_loan_no_edit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.kind in ('loan', 'loan_repay') and old.transaction_id is not null and old.mirror_of is null
     and (new.amount, new.currency, new.occurred_on, new.party_id) is distinct from (old.amount, old.currency, old.occurred_on, old.party_id) then
    raise exception 'a loan or a repayment is removed and entered again, not edited';
  end if;
  return new;
end $$;
create trigger loan_no_edit before update on app.cash_movements
  for each row execute function app.cash_loan_no_edit();

-- The same in the edit of a box line (decision 119): a loan or a repayment is not edited.
create or replace function app.cash_edit_movement(p_movement uuid, p_on date, p_amount numeric, p_notes text) returns uuid
language plpgsql set search_path = '' as $$
declare
  m app.cash_movements;
  src uuid;
  uah numeric;
  n uuid;
begin
  select * into m from app.cash_movements where id = p_movement;
  if m.id is null then raise exception 'no such movement, or not allowed' using errcode = '42501'; end if;
  if m.mirror_of is not null then raise exception 'this copy changes with the fee it copies'; end if;
  if m.kind in ('loan', 'loan_repay') then raise exception 'a loan or a repayment is removed and entered again, not edited'; end if;
  if not (m.created_by = auth.uid() or app.is_admin()) then
    raise exception 'only who recorded the movement, or an admin, edits it' using errcode = '42501';
  end if;
  if p_amount is null or p_amount = 0 then raise exception 'the amount must not be zero'; end if;
  if m.transaction_id is null then
    update app.cash_movements set occurred_on = p_on, amount = sign(m.amount) * abs(p_amount), notes = p_notes where id = p_movement;
    return p_movement;
  end if;
  -- The office's fees out of a sum (decision 146): moved again at the same rate.
  if m.kind = 'office_fee' then
    select -amount into uah from app.entries where transaction_id = m.fx_transaction_id and amount < 0 limit 1;
    if abs(p_amount) <> abs(m.amount) then uah := null; end if;
    perform app.cash_remove_movement(p_movement);
    return app.cash_office_fee(m.box_id, abs(p_amount), uah, p_on, p_notes, m.parent_id);
  end if;
  if m.fx_transaction_id is not null then
    select account_id, -amount into src, uah from app.entries where transaction_id = m.fx_transaction_id and amount < 0 limit 1;
    if abs(p_amount) <> abs(m.amount) then uah := null; end if;
    perform app.cash_remove_movement(p_movement);
    return app.cash_pay_client_fx(m.box_id, src, abs(p_amount), uah, p_on, p_notes, m.parent_id);
  end if;
  -- A payment to a client: the money it came from is the entry that went out.
  select account_id into src from app.entries where transaction_id = m.transaction_id and amount < 0 limit 1;
  perform app.cash_remove_movement(p_movement);
  n := app.cash_pay_client(m.box_id, src, abs(p_amount), p_on, p_notes, m.parent_id);
  return n;
end $$;


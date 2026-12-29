-- Automatic rules for a client's money that belongs to the office (SPEC decision 324).
--
-- Two rules, one row per client in app.office_auto_rules (admins set them):
--
-- * payout_to_office: the client is the company itself (its partners' apartments). Every payment to
--   that client out of a box (a "to_client" line: from a box, from a division of a manager's sum, or
--   a transfer to the client recorded from a property card, decision 152) also comes into the
--   office's box, as income from that client. The copy is written by the database and goes with the
--   payment (mirror_of), like the office's fees (decision 115).
--
-- * income_to_office: the client owes the office (a renovation). Whatever comes into the client's
--   money held by a manager (manager_cash) in the rule's currency goes on to the office's money at the
--   same manager, as one transfer named by the rule's label ("החזר חוב שיפוץ"). It runs when a posting
--   commits, so a report's rent and the fees taken off it (the office's automatic fee, the manager's
--   fee) are already in, and only the net moves. The client keeps `keep` (what they had when the rule
--   started); only what is above it moves. Voiding the income voids its transfer; voiding the transfer
--   by hand does not bring it back by itself, but the next income moves it again. To stop the rule,
--   set it inactive.

insert into app.txn_categories (code, label, income, expense, builtin, position)
values ('debt_repay', 'החזר חוב', false, false, true, 935)
on conflict (code) do nothing;

create table app.office_auto_rules (
  id         uuid primary key default gen_random_uuid(),
  party_id   uuid not null references app.parties on delete cascade,
  rule       text not null check (rule in ('payout_to_office', 'income_to_office')),
  label      text,
  currency   app.currency,                    -- income_to_office: which of the client's money
  keep       numeric(14, 2) not null default 0,  -- income_to_office: what stays the client's
  active     boolean not null default true,
  notes      text,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  check (rule <> 'income_to_office' or currency is not null)
);
alter table app.office_auto_rules add constraint office_auto_rules_one unique nulls not distinct (party_id, rule, currency);

alter table app.office_auto_rules enable row level security;
create policy office_read on app.office_auto_rules for select to authenticated using (app.is_admin() or app.is_management());
create policy admin_write on app.office_auto_rules for all to authenticated using (app.is_admin()) with check (app.is_admin());
create policy require_mfa on app.office_auto_rules as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null) with check (app.mfa_verified() or app.my_party_id() is not null);
grant select, insert, update, delete on app.office_auto_rules to authenticated;

-- The transfer that came out of a posting, so that voiding the posting voids it too.
alter table app.transactions add column repay_of uuid references app.transactions;
create index on app.transactions (repay_of);
grant select (repay_of) on app.transactions to authenticated;

-- One account: what is above the rule's `keep` goes to the office's money at the same holder.
-- Returns the transfer, or null when there is nothing to move.
create function app.office_rule_sweep_account(p_account uuid, p_on date, p_of uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  a app.accounts;
  r app.office_auto_rules;
  office uuid := app.office_party();
  bal numeric;
  amt numeric;
  name text;
  prop uuid;
  props int;
  t uuid;
begin
  select * into a from app.accounts where id = p_account;
  if a.id is null or a.kind <> 'manager_cash' or office is null or a.beneficiary_party_id = office then return null; end if;
  select * into r from app.office_auto_rules
  where party_id = a.beneficiary_party_id and rule = 'income_to_office' and active and currency = a.currency;
  if r.id is null then return null; end if;
  select coalesce(sum(e.amount), 0) into bal
  from app.entries e join app.transactions x on x.id = e.transaction_id and x.status = 'posted'
  where e.account_id = a.id;
  amt := round(bal - r.keep, 2);
  if amt <= 0 then return null; end if;
  select display_name into name from app.parties where id = a.beneficiary_party_id;
  select count(distinct property_id), min(property_id::text)::uuid into props, prop
  from app.entries where account_id = a.id and property_id is not null;
  if props <> 1 then prop := null; end if;
  insert into app.transactions (country_code, occurred_on, period, category, description, status, repay_of)
  values (a.country_code, p_on, date_trunc('month', p_on)::date, 'debt_repay',
          coalesce(nullif(r.label, ''), 'החזר חוב שיפוץ') || ' מ' || name || ' למשרד', 'draft', p_of)
  returning id into t;
  insert into app.entries (transaction_id, account_id, property_id, amount, currency, memo) values
    (t, a.id, prop, -amt, a.currency, coalesce(nullif(r.label, ''), 'החזר חוב שיפוץ')),
    (t, app.account_for('manager_cash', a.holder_party_id, office, a.currency, a.country_code), prop, amt, a.currency,
        coalesce(nullif(r.label, ''), 'החזר חוב שיפוץ') || ' מ' || name);
  update app.transactions set status = 'posted' where id = t;
  return t;
end $$;
revoke all on function app.office_rule_sweep_account(uuid, date, uuid) from public;

-- On a posting, when it commits: every account of the posting under a rule is swept. On a void: the
-- transfers that came out of it are voided too.
create function app.office_rules_on_post() returns trigger
language plpgsql security definer set search_path = '' as $$
declare cur app.transactions; acc uuid;
begin
  if tg_op = 'UPDATE' and new.status = 'void' and old.status = 'posted' then
    update app.transactions set status = 'void', voided_by = new.voided_by, voided_at = coalesce(new.voided_at, now()),
      void_reason = coalesce(new.void_reason, 'בוטלה ההכנסה שממנה הועבר החזר החוב')
    where repay_of = new.id and status = 'posted';
    return null;
  end if;
  if new.status <> 'posted' or (tg_op = 'UPDATE' and old.status = 'posted') or new.category = 'debt_repay' then return null; end if;
  -- Deferred: the posting may have changed since.
  select * into cur from app.transactions where id = new.id;
  if cur.status is distinct from 'posted' then return null; end if;
  for acc in
    select distinct a.id from app.entries e
    join app.accounts a on a.id = e.account_id and a.kind = 'manager_cash'
    join app.office_auto_rules r on r.party_id = a.beneficiary_party_id and r.rule = 'income_to_office' and r.active and r.currency = a.currency
    where e.transaction_id = new.id
  loop
    perform app.office_rule_sweep_account(acc, cur.occurred_on, cur.id);
  end loop;
  return null;
end $$;
revoke all on function app.office_rules_on_post() from public;
create constraint trigger office_rules_on_post after insert or update of status on app.transactions
  deferrable initially deferred for each row execute function app.office_rules_on_post();

-- Sweep a client now (admins): e.g. after setting `keep` lower, to move what they already hold.
create function app.office_rule_sweep(p_party uuid, p_on date default null) returns int
language plpgsql security definer set search_path = '' as $$
declare acc uuid; n int := 0;
begin
  if not app.is_admin() then raise exception 'only an admin runs a rule by hand' using errcode = '42501'; end if;
  for acc in
    select a.id from app.accounts a
    join app.office_auto_rules r on r.party_id = a.beneficiary_party_id and r.rule = 'income_to_office' and r.active and r.currency = a.currency
    where a.kind = 'manager_cash' and a.beneficiary_party_id = p_party
  loop
    if app.office_rule_sweep_account(acc, coalesce(p_on, current_date), null) is not null then n := n + 1; end if;
  end loop;
  return n;
end $$;
grant execute on function app.office_rule_sweep(uuid, date) to authenticated;

-- A payment to the company's own client comes into the office's box too.
create function app.cash_mirror_payout_to_office() returns trigger
language plpgsql security definer set search_path = '' as $$
declare office uuid; src text; who text;
begin
  if new.kind <> 'to_client' or new.mirror_of is not null or new.party_id is null then return new; end if;
  if tg_op = 'UPDATE' then
    update app.cash_movements set occurred_on = new.occurred_on, amount = -new.amount, currency = new.currency
    where mirror_of = new.id;
    return new;
  end if;
  if not exists (select 1 from app.office_auto_rules where party_id = new.party_id and rule = 'payout_to_office' and active) then return new; end if;
  select id into office from app.cash_boxes where is_office order by position limit 1;
  if office is null or office = new.box_id then return new; end if;
  select name into src from app.cash_boxes where id = new.box_id;
  select display_name into who from app.parties where id = new.party_id;
  insert into app.cash_movements (box_id, occurred_on, amount, currency, kind, party_id, notes, mirror_of)
  values (office, new.occurred_on, -new.amount, new.currency, 'income', new.party_id,
          'העברה ל' || who || ' מ' || src || coalesce(': ' || new.notes, ''), new.id);
  return new;
end $$;
revoke all on function app.cash_mirror_payout_to_office() from public;
create trigger mirror_payout_to_office after insert or update on app.cash_movements
  for each row execute function app.cash_mirror_payout_to_office();

-- The rules for the three clients Yossi named (29.12.2026), by id (no names in the repository). The
-- two who owe the office keep what they held in hryvnia when the rule started; only new income moves.
insert into app.office_auto_rules (party_id, rule, label, notes)
select id, 'payout_to_office', 'לקופת החברה', 'החלטה 324' from app.parties
where id = '5cf066a6-28b0-59a5-aab0-b70209f365fd'
on conflict do nothing;
insert into app.office_auto_rules (party_id, rule, label, currency, keep, notes)
select p.id, 'income_to_office', 'החזר חוב שיפוץ', 'UAH',
       coalesce((select sum(e.amount) from app.accounts a
                 join app.entries e on e.account_id = a.id
                 join app.transactions t on t.id = e.transaction_id and t.status = 'posted'
                 where a.kind = 'manager_cash' and a.beneficiary_party_id = p.id and a.currency = 'UAH'), 0),
       'החלטה 324'
from app.parties p
where p.id in ('e031ea15-137a-5d71-8eec-4fced28a3cfa', '276e155e-9a60-5473-8717-38fb82b02e0b')
on conflict do nothing;

-- Verifying transfers to owners against the owner's bank statement (SPEC decision 293).
-- An office worker uploads a Libra statement in the intake screen; every credit that matches a
-- transfer a manager reported (same amount and currency) marks that transfer "verified". A
-- verification is a row of app.transfer_confirmations (decision 209), so posted transactions
-- stay as they are, and a transfer is verified once, by hand or by a statement.
-- Nothing was verified by a statement before this: every transfer starts unverified.

alter table app.transfer_confirmations
  add column method text not null default 'manual' check (method in ('manual', 'bank_statement')),
  -- What the statement shows. The bank's date can differ from the reported one: the office
  -- was asked and agreed that it is the same transfer.
  add column bank_date date,
  add column bank_amount numeric(14,2),
  add column bank_ref text,
  add column bank_iban text,
  add column bank_details text,
  add constraint bank_fields check (method = 'manual' or (bank_date is not null and bank_amount is not null and bank_iban is not null));

-- One bank credit verifies one transfer.
create unique index transfer_confirmations_bank_ref on app.transfer_confirmations (bank_iban, bank_ref) where bank_ref is not null;

-- Every posted transfer into an owner's own account, of any date, with its verification.
-- (app.owner_transfers keeps decision 209's list on the dashboard: transfers from 26.11.2026.)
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

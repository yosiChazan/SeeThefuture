-- Taking decision 279 back (15.12.2026, at Yossi's request): no Gmail connection and no automatic
-- confirmations from the bank's e-mails. Transfers to owners are confirmed by hand, as in decision
-- 209. Everything migration 113 added is removed; it was never connected, so nothing is lost.

do $$ begin perform cron.unschedule('gmail-bank-receipts'); exception when others then null; end $$;

drop trigger if exists bank_receipt_unconfirmed on app.transfer_confirmations;
drop function if exists app.bank_receipt_unconfirmed();
drop function if exists app.match_bank_receipts();
drop function if exists app.match_bank_receipt(uuid, uuid);
drop function if exists app.set_bank_receipt_ignored(uuid, boolean);
drop function if exists app.receipt_candidates(uuid);
drop function if exists app.contract_numbers(text);

-- The view as migration 84 made it.
drop view app.owner_transfers;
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

alter table app.transfer_confirmations drop column receipt_id;
delete from app.transfer_confirmations where confirmed_by is null;
alter table app.transfer_confirmations alter column confirmed_by set not null;
drop policy staff_undo on app.transfer_confirmations;
create policy staff_undo on app.transfer_confirmations for delete to authenticated
  using (confirmed_by = auth.uid() or app.is_admin());
revoke select, insert on app.transfer_confirmations from service_role;

drop table app.bank_holder_names;
drop table app.bank_receipts;
drop table app.gmail_account;

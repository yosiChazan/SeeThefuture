-- Itai's transfers to owners confirmed from the bank's own e-mails (SPEC decision 279).
--
-- Libra Internet Bank mails every credit to an owner's account ("Incasare noua") to the office
-- mailbox. The Edge Function gmail-sync reads that mailbox (Gmail, read only), keeps the credits
-- whose payer is Itai's company (EDEN INVESTMENTS / LIAD) here, and asks the database to match
-- them against the transfers to owners that wait for a confirmation (decision 209). A credit that
-- fits exactly one transfer confirms it by itself; the rest wait on the dashboard for a person.
--
-- Credits from anyone else (tenants, other companies) are kept as their message id only, so that
-- they are not read again: no name, amount or account of theirs is stored.

-- The connected mailbox. The refresh token can read the whole mailbox, so no user ever reads it
-- (column grants), and the table has no audit trigger, which would copy it into audit_log every
-- hour. An admin sees which mailbox is connected and the last run, and sets the payers.
create table app.gmail_account (
  id             int primary key default 1 check (id = 1),
  email          text not null,
  refresh_token  text not null,
  payers         text[] not null default '{EDEN INVESTMENTS,LIAD}',  -- whose credits are Itai's transfers
  scan_from      date not null default '2026-11-20',
  connected_by   uuid,
  connected_at   timestamptz not null default now(),
  last_scan_at   timestamptz,
  last_result    jsonb,
  last_error     text
);
alter table app.gmail_account enable row level security;
create policy admin_read on app.gmail_account for select to authenticated using (app.is_admin());
create policy admin_payers on app.gmail_account for update to authenticated using (app.is_admin()) with check (app.is_admin());
create policy admin_disconnect on app.gmail_account for delete to authenticated using (app.is_admin());
create policy require_mfa on app.gmail_account as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null)
  with check (app.mfa_verified() or app.my_party_id() is not null);
grant select (id, email, payers, scan_from, connected_by, connected_at, last_scan_at, last_result, last_error) on app.gmail_account to authenticated;
grant update (payers, scan_from) on app.gmail_account to authenticated;
grant delete on app.gmail_account to authenticated;
grant select, insert, update, delete on app.gmail_account to service_role;

create table app.bank_receipts (
  id              uuid primary key default gen_random_uuid(),
  gmail_id        text not null unique,
  relevant        boolean not null,                 -- paid by the manager's company
  bank            text,                             -- 'libra'
  received_on     date,
  amount          numeric(14,2),
  currency        app.currency,
  holder          text,                             -- the account holder, as the bank writes it
  payer           text,
  details         text,
  reference       text,
  mail_url        text,
  status          text not null default 'open' check (status in ('open', 'matched', 'ignored', 'other')),
  auto_ok         boolean not null default true,    -- false after a person took an automatic match back
  transaction_id  uuid references app.transactions on delete set null,
  matched_by      uuid,                             -- null: matched automatically
  matched_at      timestamptz,
  created_at      timestamptz not null default now(),
  check (relevant = (status <> 'other')),
  check (not relevant or (received_on is not null and amount > 0 and currency is not null)),
  check ((status = 'matched') = (transaction_id is not null))
);
create unique index bank_receipts_one_per_transfer on app.bank_receipts (transaction_id) where status = 'matched';
create index on app.bank_receipts (status) where relevant;

-- The account holder's name as the bank writes it, learned from every match: next time the same
-- name points to the same owner.
create table app.bank_holder_names (
  holder      text primary key,
  party_id    uuid not null references app.parties on delete cascade,
  created_at  timestamptz not null default now()
);

alter table app.bank_receipts enable row level security;
alter table app.bank_holder_names enable row level security;
create policy staff_read on app.bank_receipts for select to authenticated using (app.is_staff() and relevant);
create policy staff_read on app.bank_holder_names for select to authenticated using (app.is_staff());
create policy require_mfa on app.bank_receipts as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null)
  with check (app.mfa_verified() or app.my_party_id() is not null);
create policy require_mfa on app.bank_holder_names as restrictive for all to authenticated
  using (app.mfa_verified() or app.my_party_id() is not null)
  with check (app.mfa_verified() or app.my_party_id() is not null);
grant select on app.bank_receipts, app.bank_holder_names to authenticated;
grant select, insert, update on app.bank_receipts to service_role;
grant select, insert on app.bank_holder_names to service_role;

-- A confirmation can now come from a bank e-mail, made by no person (confirmed_by null).
alter table app.transfer_confirmations alter column confirmed_by drop not null;
alter table app.transfer_confirmations add column receipt_id uuid references app.bank_receipts on delete set null;
-- An automatic confirmation is taken back by anyone who may edit that country.
drop policy staff_undo on app.transfer_confirmations;
create policy staff_undo on app.transfer_confirmations for delete to authenticated
  using (confirmed_by = auth.uid() or app.is_admin()
         or (confirmed_by is null and exists (select 1 from app.transactions t
                                              where t.id = transaction_id and app.can_edit_country(t.country_code))));
grant select, insert on app.transfer_confirmations to service_role;

create or replace view app.owner_transfers with (security_invoker = true) as
select t.id as transaction_id, t.occurred_on, t.description, t.country_code, t.approved_at,
       e.amount, e.currency, a.beneficiary_party_id as owner_id, p.display_name as owner_name, e.property_id,
       c.confirmed_at, c.confirmed_by, c.note, c.receipt_id, r.mail_url
from app.transactions t
join app.entries e on e.transaction_id = t.id and e.amount > 0
join app.accounts a on a.id = e.account_id and a.kind = 'client_bank'
join app.parties p on p.id = a.beneficiary_party_id
left join app.transfer_confirmations c on c.transaction_id = t.id
left join app.bank_receipts r on r.id = c.receipt_id
where t.category = 'transfer' and t.status = 'posted' and t.approved_at >= '2026-11-26';

-- Contract numbers in free text: "ctr. 624" from the bank, "חוזה 649" / "contract 559" from Itai.
create function app.contract_numbers(s text) returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct m[1]), '{}')
  from regexp_matches(coalesce(s, ''), '(?:ctr|contract|contr|contractul|חוזה)\.?\s*(?:nr\.?\s*|no\.?\s*)?(\d{2,5})', 'gi') m
$$;

-- The transfers a credit may belong to: same currency and amount, recorded from 10 days before to
-- 5 days after the credit, still waiting for a confirmation. owner_hint: something besides the
-- amount points to that owner (a learned name, the contract number, or the holder's name in the
-- owner's names or the transfer's text). libra: the owner has an account at Libra.
create function app.receipt_candidates(p_receipt uuid)
returns table (transaction_id uuid, owner_id uuid, owner_name text, occurred_on date, amount numeric,
               currency app.currency, description text, owner_hint boolean, libra boolean)
language sql stable set search_path = '' as $$
  select o.transaction_id, o.owner_id, o.owner_name, o.occurred_on, o.amount, o.currency, o.description,
         ( exists (select 1 from app.bank_holder_names h where h.holder = r.holder and h.party_id = o.owner_id)
           or app.contract_numbers(r.details) && app.contract_numbers(o.description)
           or exists (select 1 from regexp_split_to_table(upper(coalesce(r.holder, '')), '\s+') w
                      where length(w) >= 3
                        and position(w in upper(coalesce(p.legal_name, '') || ' ' || p.display_name || ' ' || coalesce(o.description, ''))) > 0)
         ) as owner_hint,
         exists (select 1 from app.accounts a where a.beneficiary_party_id = o.owner_id and a.kind = 'client_bank'
                 and a.bank_name ilike '%libra%') as libra
  from app.bank_receipts r
  join app.owner_transfers o on o.currency = r.currency and abs(o.amount - r.amount) < 0.005
   and o.occurred_on between r.received_on - 10 and r.received_on + 5
   and o.confirmed_at is null
  join app.parties p on p.id = o.owner_id
  where r.id = p_receipt and r.relevant
$$;

-- Matches the open credits by themselves. A credit is confirmed only when exactly one transfer
-- fits it, something besides the amount points to that owner (or the owner banks at Libra), and
-- no other open credit fits that same transfer. Returns how many transfers were confirmed.
create function app.match_bank_receipts() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; c record; n int := 0; k int;
begin
  for r in select * from app.bank_receipts where relevant and status = 'open' and auto_ok order by received_on, created_at loop
    select count(*) into k from app.receipt_candidates(r.id);
    if k <> 1 then continue; end if;
    select * into c from app.receipt_candidates(r.id);
    if not (c.owner_hint or c.libra) then continue; end if;
    if exists (select 1 from app.bank_receipts r2 cross join lateral app.receipt_candidates(r2.id) x
               where r2.id <> r.id and r2.relevant and r2.status = 'open' and x.transaction_id = c.transaction_id) then
      continue;
    end if;
    insert into app.transfer_confirmations (transaction_id, confirmed_by, note, receipt_id)
    values (c.transaction_id, null,
            format('אומת אוטומטית: הודעת זיכוי מהבנק %s, %s %s', to_char(r.received_on, 'DD.MM.YYYY'), r.amount, r.currency), r.id);
    update app.bank_receipts set status = 'matched', transaction_id = c.transaction_id, matched_at = now() where id = r.id;
    if r.holder is not null then
      insert into app.bank_holder_names (holder, party_id) values (r.holder, c.owner_id) on conflict do nothing;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- A person matches a credit to a transfer (any transfer waiting for a confirmation, in a
-- country they may edit). The owner of that transfer is learned for the holder's name.
create function app.match_bank_receipt(p_receipt uuid, p_transaction uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare r app.bank_receipts; o record;
begin
  if not (app.is_staff() and app.mfa_verified()) then raise exception 'staff only'; end if;
  select * into r from app.bank_receipts where id = p_receipt and relevant for update;
  if r.id is null or r.status <> 'open' then raise exception 'this bank e-mail is not open'; end if;
  select * into o from app.owner_transfers where transaction_id = p_transaction and confirmed_at is null
   order by (currency = r.currency and abs(amount - r.amount) < 0.005) desc limit 1;
  if o.transaction_id is null then raise exception 'this transfer is not waiting for a confirmation'; end if;
  if not app.can_edit_country(o.country_code) then raise exception 'no edit rights in this country'; end if;
  insert into app.transfer_confirmations (transaction_id, confirmed_by, note, receipt_id)
  values (p_transaction, auth.uid(),
          format('הודעת זיכוי מהבנק %s, %s %s', to_char(r.received_on, 'DD.MM.YYYY'), r.amount, r.currency), r.id);
  update app.bank_receipts set status = 'matched', transaction_id = p_transaction, matched_by = auth.uid(), matched_at = now()
   where id = r.id;
  if r.holder is not null then
    insert into app.bank_holder_names (holder, party_id) values (r.holder, o.owner_id)
    on conflict (holder) do update set party_id = excluded.party_id;
  end if;
end $$;

-- Not one of Itai's transfers to an owner (a deposit refund, a payment between the company's own
-- accounts...): off the list. Brought back the same way.
create function app.set_bank_receipt_ignored(p_receipt uuid, p_ignored boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not (app.is_staff() and app.mfa_verified()) then raise exception 'staff only'; end if;
  update app.bank_receipts set status = case when p_ignored then 'ignored' else 'open' end
   where id = p_receipt and relevant and status = case when p_ignored then 'open' else 'ignored' end;
  if not found then raise exception 'this bank e-mail cannot change'; end if;
end $$;

-- A confirmation taken back: its credit is open again, for a person only (no automatic match).
create function app.bank_receipt_unconfirmed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.receipt_id is not null then
    update app.bank_receipts set status = 'open', transaction_id = null, matched_by = null, matched_at = null, auto_ok = false
     where id = old.receipt_id;
  end if;
  return old;
end $$;
create trigger bank_receipt_unconfirmed after delete on app.transfer_confirmations
  for each row execute function app.bank_receipt_unconfirmed();

revoke all on function app.match_bank_receipts() from public;
revoke all on function app.match_bank_receipt(uuid, uuid) from public;
revoke all on function app.set_bank_receipt_ignored(uuid, boolean) from public;
revoke all on function app.bank_receipt_unconfirmed() from public;
grant execute on function app.match_bank_receipts() to service_role;
grant execute on function app.match_bank_receipt(uuid, uuid) to authenticated;
grant execute on function app.set_bank_receipt_ignored(uuid, boolean) to authenticated;
grant execute on function app.receipt_candidates(uuid) to authenticated, service_role;
grant execute on function app.contract_numbers(text) to authenticated, service_role;

create trigger audit after insert or update or delete on app.bank_receipts
  for each row execute function app.audit();

-- Every hour at :35 the database asks gmail-sync to read new bank e-mails. Skipped where pg_cron
-- or pg_net is missing. The function reads at most once in 50 minutes when no admin calls it.
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('gmail-bank-receipts', '35 * * * *',
    $cmd$select net.http_post(url := 'https://oqvanprfxsdonzldgtnq.supabase.co/functions/v1/gmail-sync', body := '{"action": "scan"}'::jsonb, headers := '{"Content-Type": "application/json"}'::jsonb)$cmd$);
exception when others then
  raise notice 'pg_cron not available: %', sqlerrm;
end $$;

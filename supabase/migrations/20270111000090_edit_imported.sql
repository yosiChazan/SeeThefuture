-- An admin edits a movement that came from a report too (SPEC decision 227). As with a movement
-- entered by hand, the posted one is voided and the corrected one posted. The corrected one keeps
-- the report it came from (import_batch_id, so its source), keeps the lines it had outside the
-- client's accounts (a fee's payee, VAT), scaled to the new amount, and takes over the report's
-- row, so that reading the same report again finds it and does not post the old line again.

create or replace function app.edit_manual_entry(p_txn uuid, p_on date, p_period date, p_category app.txn_category, p_description text,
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

-- The report's row follows its movement when the movement is replaced by a corrected one.
create or replace function app.relink_import(p_old uuid, p_new uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from app.import_rows where transaction_id = p_old) then return; end if;
  if not (app.mfa_verified() and app.is_admin()) then raise exception 'only an admin edits a movement from a report' using errcode = '42501'; end if;
  if not exists (select 1 from app.transactions where id = p_old and status = 'void') then raise exception 'the movement it replaces was not voided'; end if;
  if not exists (select 1 from app.transactions where id = p_new and status <> 'void') then raise exception 'no such movement'; end if;
  update app.import_rows set transaction_id = p_new where transaction_id = p_old;
end $$;
revoke all on function app.relink_import(uuid, uuid) from public;
grant execute on function app.relink_import(uuid, uuid) to authenticated;

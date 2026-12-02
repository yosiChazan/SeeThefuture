-- Movements posted on the wrong apartment go to another (decision 238): an apartment split in two
-- ("Beldiman 31" → 31 and 31-SMALL) after some of its report was already posted. As with any
-- correction, the posted movement is voided and an equal one is posted on the other apartment:
-- the same date, month, kind, text and amounts, in the same kinds of account, now of the other
-- apartment's owners on that date (split by their shares). Lines outside the client's accounts
-- move as they are. A movement from a report keeps its report, and the report's row follows it
-- (so reading the report again does not post it on the old apartment). An STF fee follows its
-- rent by itself (voided with the old rent, made again for the new one). A payment from a cash
-- box is moved in the box, not here. A movement from a report: an admin; one entered by hand:
-- finance of its country, or an admin.
create or replace function app.move_to_property(p_txns uuid[], p_property uuid, p_reason text)
returns int language plpgsql set search_path = '' as $$
declare
  t record;
  g record;
  x record;
  target_country char(2);
  props int;
  prop uuid;
  n uuid;
  moved int := 0;
begin
  if coalesce(trim(p_reason), '') = '' then raise exception 'a reason is needed'; end if;
  select c.country_code into target_country from app.properties p join app.buildings b on b.id = p.building_id join app.cities c on c.id = b.city_id where p.id = p_property;
  if target_country is null then raise exception 'no such property'; end if;

  for t in select id, country_code, occurred_on, period, category, description, status, import_batch_id, fee_of
           from app.transactions where id = any (p_txns) order by occurred_on, id loop
    if t.fee_of is not null then continue; end if;   -- follows its rent
    if t.status <> 'posted' then raise exception 'movement % is not posted', t.id; end if;
    if t.country_code <> target_country then raise exception 'the other apartment is in another country'; end if;
    if t.import_batch_id is not null and not app.is_admin() then
      raise exception 'only an admin moves a movement from a report' using errcode = '42501';
    end if;
    if not (app.is_admin() or app.can_approve_country(t.country_code)) then
      raise exception 'only finance moves a movement' using errcode = '42501';
    end if;
    if exists (select 1 from app.cash_movements where transaction_id = t.id) then
      raise exception 'a payment from a cash box is moved in the box';
    end if;
    select count(distinct property_id), min(property_id::text)::uuid into props, prop from app.entries where transaction_id = t.id;
    if props <> 1 then raise exception 'movement % is not of one apartment', t.id; end if;
    if prop = p_property then continue; end if;

    perform app.void_transaction(t.id, 'הועבר לנכס אחר: ' || trim(p_reason));
    insert into app.transactions (country_code, occurred_on, period, category, description, status, import_batch_id)
    values (t.country_code, t.occurred_on, t.period, t.category, t.description, 'draft', t.import_batch_id) returning id into n;

    -- The client's accounts: per kind of account, who holds it, and currency, as one line, split
    -- again among the new apartment's owners.
    for g in
      select a.kind, case when a.kind = 'client_bank' or a.holder_party_id = a.beneficiary_party_id then 'beneficiary' else a.holder_party_id::text end as holder,
             e.currency, sum(e.amount) as amount, max(e.fx_rate) as fx_rate, max(e.memo) as memo
      from app.entries e join app.accounts a on a.id = e.account_id
      where e.transaction_id = t.id
      group by 1, 2, 3
    loop
      perform app.post_import_entry(n, p_property, null, t.country_code, t.occurred_on, jsonb_strip_nulls(jsonb_build_object(
        'amount', g.amount, 'currency', g.currency, 'fx_rate', g.fx_rate, 'memo', g.memo,
        'account', jsonb_build_object('kind', g.kind, 'holder', g.holder))));
    end loop;
    for x in select external_party_id, amount, currency, fx_rate, memo from app.entries where transaction_id = t.id and account_id is null loop
      insert into app.entries (transaction_id, external_party_id, property_id, amount, currency, fx_rate, memo)
      values (n, x.external_party_id, p_property, x.amount, x.currency, x.fx_rate, x.memo);
    end loop;
    if exists (select 1 from app.import_rows where transaction_id = t.id) then
      perform app.relink_import(t.id, n);
      update app.import_rows set property_id = p_property, raw = raw || '{"own_property": true}'::jsonb where transaction_id = n;
    end if;
    update app.transactions set status = 'posted' where id = n;
    moved := moved + 1;
  end loop;
  return moved;
end $$;
revoke all on function app.move_to_property(uuid[], uuid, text) from public;
grant execute on function app.move_to_property(uuid[], uuid, text) to authenticated;

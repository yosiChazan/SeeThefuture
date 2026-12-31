-- Daily official exchange rates for every currency of the system (decision 338), for the
-- currency calculator on every screen. Until now only USD/UAH was fetched, on the 1st of
-- the month, for Yarach. The calculator only shows numbers; nothing in the ledger is
-- converted by it (SPEC §6.2).
--
-- One request a day to the National Bank of Ukraine, which publishes every currency against
-- the hryvnia (USD, EUR, ILS, RON, GEL). Any pair is the cross rate through UAH.

-- All the NBU's currencies for a date (the answer is read back by collect_usd_rates).
create function app.request_fx_rates(p_date date default current_date) returns bigint
language plpgsql security definer set search_path = '' as $$
declare id bigint;
begin
  select net.http_get(format('https://bank.gov.ua/NBUStatService/v1/statdirectory/exchange?date=%s&json', to_char(p_date, 'YYYYMMDD')))
  into id;
  insert into app.fx_requests (request_id, rate_date) values (id, p_date);
  return id;
end $$;
revoke execute on function app.request_fx_rates(date) from public, anon, authenticated;

-- Reads the answers that arrived: [{"cc": "USD", "rate": 41.5}, {"cc": "EUR", ...}] → app.fx_rates,
-- one row per currency of the system (CC/UAH). Same name as before, so the Yarach and Odessa
-- functions that call it keep working; an answer to the old dollar-only request is one element.
create or replace function app.collect_usd_rates() returns int
language plpgsql security definer set search_path = '' as $$
declare r record; e jsonb; got int := 0; v numeric; cc text;
begin
  for r in select q.request_id, q.rate_date, h.status_code, h.content
           from app.fx_requests q join net._http_response h on h.id = q.request_id where not q.done
  loop
    if r.status_code = 200 then
      begin
        for e in select * from jsonb_array_elements(r.content::jsonb) loop
          cc := e ->> 'cc';
          v := (e ->> 'rate')::numeric;
          if cc in ('USD', 'EUR', 'ILS', 'RON', 'GEL') and v > 0 then
            insert into app.fx_rates (rate_date, base, quote, rate, source) values (r.rate_date, cc::app.currency, 'UAH', v, 'NBU')
            on conflict (rate_date, base, quote, source) do update set rate = excluded.rate;
            got := got + 1;
          end if;
        end loop;
      exception when others then null;   -- not JSON: nothing to read
      end;
    end if;
    update app.fx_requests set done = true where request_id = r.request_id;
  end loop;
  return got;
exception when undefined_table or invalid_schema_name then
  return 0;   -- no pg_net (the local test database)
end $$;

-- The latest rate of each currency against the hryvnia, for the calculator. NBU first; a
-- manual rate only where the NBU has none for that day or later.
create function app.latest_fx_rates() returns table (base app.currency, rate numeric, rate_date date, source text)
language sql stable security invoker set search_path = '' as $$
  select distinct on (r.base) r.base, r.rate, r.rate_date, r.source
  from app.fx_rates r
  where r.quote = 'UAH'
  order by r.base, r.rate_date desc, (r.source = 'NBU') desc
$$;
grant execute on function app.latest_fx_rates() to authenticated;

-- Every day at 08:15 Israel time (06:15 UTC); the answers are read at 06:25 and once an hour
-- after that, in case the bank was slow. Today's rates are asked for once now as well.
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('fx-rates-daily', '15 6 * * *', 'select app.request_fx_rates(current_date)');
  perform cron.schedule('fx-rates-collect', '25 * * * *', 'select app.collect_usd_rates()');
exception when others then
  raise notice 'pg_cron not available: %', sqlerrm;
end $$;

do $$
begin
  perform app.request_fx_rates(current_date);
exception when others then
  raise notice 'pg_net not available: %', sqlerrm;
end $$;

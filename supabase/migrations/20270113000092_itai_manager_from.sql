-- Itai's management (decision 234) starts at the first movement Itai reported on each apartment:
-- the earliest posted movement that an approved intake of his client file posted on it (the same
-- file that chose the apartments, decision 233). Only the agreements migration 91 made.
update app.management_agreements m set valid_from = f.first_on
from (
  select r.property_id, min(t.occurred_on) as first_on
  from app.import_rows r
  join app.import_batches bt on bt.id = r.batch_id
  join app.import_sources s on s.id = bt.source_id
  join app.transactions t on t.id = r.transaction_id
  where s.adapter = 'itai_client_xlsx' and bt.status = 'committed' and t.status = 'posted' and r.property_id is not null
  group by r.property_id
) f
where m.property_id = f.property_id
  and m.manager_party_id = 'a0000000-0000-4000-8000-000000000005'
  and m.valid_to is null and m.notes like '%החלטה 233%'
  and f.first_on < m.valid_from;

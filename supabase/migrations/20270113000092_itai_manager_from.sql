-- Itai's management (decision 234) starts at the first posted movement in his name on each
-- apartment: the earliest movement in an account Itai holds, on that apartment. An apartment with
-- none keeps the day it was set (2.12.2026). Only the agreements migration 91 made.
update app.management_agreements m set valid_from = f.first_on
from (
  select e.property_id, min(t.occurred_on) as first_on
  from app.entries e
  join app.accounts a on a.id = e.account_id
  join app.transactions t on t.id = e.transaction_id
  where a.holder_party_id = 'a0000000-0000-4000-8000-000000000005' and t.status = 'posted' and e.property_id is not null
  group by e.property_id
) f
where m.property_id = f.property_id
  and m.manager_party_id = 'a0000000-0000-4000-8000-000000000005'
  and m.valid_to is null and m.notes like '%החלטה 233%'
  and f.first_on < m.valid_from;

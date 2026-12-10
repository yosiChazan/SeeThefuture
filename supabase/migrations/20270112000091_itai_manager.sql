-- Itai manages the Bucharest apartments of his client file (decision 233): every apartment, not
-- sold, that one of his approved file intakes posted to, and that has no open management
-- agreement yet, gets one with Itai as its manager. The fee is not set here ('none'); it is set
-- on the property card when known. Apartments of Ofir keep Ofir.
insert into app.management_agreements (property_id, manager_party_id, fee_model, valid_from, notes)
select distinct r.property_id, 'a0000000-0000-4000-8000-000000000005'::uuid, 'none'::app.fee_model, '2026-12-02'::date, 'מנהל הנכס בבוקרשט: הדירות שבקובץ של איתי (החלטה 233)'
from app.import_rows r
join app.import_batches bt on bt.id = r.batch_id
join app.import_sources s on s.id = bt.source_id
join app.properties p on p.id = r.property_id
where s.adapter = 'itai_client_xlsx' and bt.status = 'committed' and p.status <> 'sold'
  and not exists (select 1 from app.management_agreements m where m.property_id = r.property_id and m.valid_to is null);

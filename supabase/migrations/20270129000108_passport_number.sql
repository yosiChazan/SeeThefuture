-- A client's passport number (decision 273), kept with the ID number in party_identity (same
-- rights: staff read, editors write), for forms such as Alliance's access form. Either number
-- may be missing, not both.
alter table app.party_identity alter column id_number drop not null;
alter table app.party_identity add column passport_number text check (passport_number is null or length(trim(passport_number)) between 4 and 20);
alter table app.party_identity add constraint party_identity_some_number check (id_number is not null or passport_number is not null);

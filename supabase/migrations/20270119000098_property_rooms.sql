-- How many rooms an apartment in Georgia has (decision 249): a studio, or 1 to 3 rooms; empty
-- when not known. Only Georgia for now.
alter table app.properties add column rooms text check (rooms in ('studio', '1', '2', '3'));

-- How many rooms an apartment has (decision 249): a number, halves allowed (2.5), or not known.
alter table app.properties add column rooms numeric(3,1) check (rooms is null or (rooms > 0 and rooms * 2 = round(rooms * 2)));

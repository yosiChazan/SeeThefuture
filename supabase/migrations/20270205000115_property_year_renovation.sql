-- When the apartment was built, and whether it was renovated and how (decision 281).
-- All three are empty when not known. The description belongs to a renovated apartment only.
alter table app.properties
  add column year_built smallint check (year_built between 1800 and 2100),
  add column renovated boolean,
  add column renovation_notes text,
  add constraint properties_renovation_notes_check check (renovation_notes is null or renovated);

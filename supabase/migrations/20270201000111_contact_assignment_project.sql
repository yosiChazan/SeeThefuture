-- A contact can be responsible for a whole project too (SPEC decision 277), beside a property,
-- a building, a city or a country: the project's lawyer, the developer's representative, the
-- manager of a complex. The property card shows the contact for every property in the project's
-- buildings.
alter table app.contact_assignments add column project_id uuid references app.projects on delete cascade;
alter table app.contact_assignments drop constraint contact_assignments_check;
alter table app.contact_assignments add constraint contact_assignments_check
  check (num_nonnulls(property_id, building_id, project_id, city_id, country_code) = 1);

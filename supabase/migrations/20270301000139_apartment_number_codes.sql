-- Apartment codes are the apartment's number (SPEC decision 330): "48", or with a letter when the
-- number repeats ("48A", "48B"). Typed in the team bot after ד ("ד 48 נשבר הדוד"). The old form
-- (letters then digits, "B17") stays allowed.
alter table app.properties drop constraint properties_short_code_check;
alter table app.properties add constraint properties_short_code_check
  check (short_code ~ '^([A-Z]{1,3}[0-9]{1,4}|[0-9]{1,4}[A-Z]?)$');

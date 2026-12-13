-- Hotel Alliance as a property manager (decision 275): it runs the Alliance apartments it rents
-- out (40% per reservation), so it is one of the choices of "מנהל נכס" on the property card.
-- From now on the office adds managers itself in Settings → מנהלי נכסים.
insert into app.party_roles (party_id, role)
select id, 'manager' from app.parties where id = 'b0000000-0000-4000-8000-0000000a11a1'
on conflict do nothing;

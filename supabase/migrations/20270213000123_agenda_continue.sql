-- "Continue later" on an agenda line (decision 295): the person worked on it, stopped, and will
-- go on later. The minutes already worked are kept, so the average time per line (decision 294)
-- counts the whole line, not only its last stretch.
alter table app.agenda_items add column worked_minutes int not null default 0 check (worked_minutes between 0 and 100000);

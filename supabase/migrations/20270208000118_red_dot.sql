-- Red dot ("bulina roșie", decision 286): a Bucharest building that the seismic-risk list
-- (AMCCRS) puts in class RsI, or in the old class U1 that counts the same. Romania only:
-- true = red dot, false = checked and not red, empty = not known. Yellow (RsII, U3) stays empty.
alter table app.properties
  add column red_dot boolean,
  add constraint properties_red_dot_romania check (red_dot is null or country_code = 'RO');

-- The red ones from Yossi's map of the Bucharest apartments (15.12.2026), by building and apartment.
update app.properties p set red_dot = true
  from app.buildings b
  where b.id = p.building_id and p.country_code = 'RO'
    and (b.name, p.unit_no) in (
      ('Beldiman', '31-BIG'), ('Beldiman', '31-SMALL'), ('Beldiman', '57'), ('Alexandru Beldiman 1', '60'),
      ('Boteanu 3A', '32-LOT1-BIG'), ('Boteanu 3A', '32-LOT2'), ('Boteanu 3A', '32-LOT3-SMALL'),
      ('Calea Mosilor 96', '2'), ('Plevnei 1, sc1, et 4, ap 12', '12'),
      ('Carol I 47', '7-BIG'), ('Carol I 47', '7-SMALL'),
      ('Cavafii Vechi 17', '11'), ('Cavafii Vechi 17', '13'),
      ('Dimitrie Bolintineanu 5', '41'), ('Dionisie Lupu 53', '14'),
      ('Gh Magheru 12-14', '19'), ('Gh Magheru 29', '44'), ('Grivitei 33', '16'),
      ('Intrarea Victor Eftimiu 9', '40'),
      ('Brezoianu', '12A'), ('Brezoianu', '33'), ('Ion Brezoianu 38A', '10'),
      ('Ghica', '23'), ('Ion Ghica 1', '31'), ('Ghica', '65'),
      ('Maria Rosetti 36', '11-BIG'), ('Maria Rosetti 36', '11-SMALL'),
      ('Nicolae Balcescu 32-34', '17-LOT1-BIG'), ('Nicolae Balcescu 32-34', '17-LOT2-SMALL'),
      ('Sipotul Fantanilor 5', '13'),
      ('Vasile Lascar 6', '6-1'), ('Vasile Lascar 6', '6-2'), ('Vasile Lascar 6', '7-1'), ('Vasile Lascar 6', '7-2'));

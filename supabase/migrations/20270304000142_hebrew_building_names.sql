-- Hebrew names for buildings and projects (decision 335, 30.12.2026, Yossi: "I want everything in
-- Hebrew"). The bot and the office app show the Hebrew name; the original name stays for search,
-- documents and imports. Numbered buildings inside a project ("Lake city", building 2.4) take the
-- project's Hebrew name and keep their number.

alter table app.buildings add column name_he text;
alter table app.projects add column name_he text;

update app.projects p set name_he = v.he
from (values ('Lake city', 'לייק סיטי'), ('Metropolis', 'מטרופוליס'), ('Lucky Land', 'לאקי לנד'), ('Tobol', 'טובול'),
             ('Arcadia', 'ארקדיה'), ('Alliance - Meroit Card yard', 'אליאנס קורטיארד מריוט'), ('Panorama', 'פנורמה'),
             ('Marina club', 'מרינה קלאב'), ('Holiday Inn', 'הולידיי אין'), ('Tbilisi', 'טביליסי')) v(name, he)
where p.name = v.name;

update app.buildings b set name_he = v.he
from app.cities c,
     (values
      ('בטומי', 'Alliance - Meroit Card yard', 'אליאנס קורטיארד מריוט'), ('בטומי', 'Panorama', 'פנורמה'),
      ('בטומי', 'Marina club', 'מרינה קלאב'), ('בטומי', 'Holiday Inn', 'הולידיי אין'), ('טביליסי', 'Horizon', 'הורייזן'),
      ('קייב', 'פרויקט טובול', 'טובול'), ('אודסה', 'Arcadia', 'ארקדיה'), ('אודסה', '(unknown)', 'אודסה, כתובת לא ידועה'),
      ('אתונה', 'Boda', 'בודה'), ('אתונה', 'Akadimos', 'אקדימוס'), ('אתונה', 'Soneriou', 'סונריו'),
      ('אתונה', 'Aristotelous 58', 'אריסטוטלוס 58'), ('אתונה', 'Aristotelous', 'אריסטוטלוס'),
      ('אתונה', 'Ioulianou 30', 'יוליאנו 30'), ('אתונה', 'Ioulianou 47', 'יוליאנו 47'), ('אתונה', 'Derigny 40', 'דריני 40'),
      ('אתונה', 'Derigny 40a', 'דריני 40א'), ('אתונה', 'Elpidos 14', 'אלפידוס 14'), ('אתונה', 'Feron 13', 'פרון 13'),
      ('אתונה', 'Paraskevopoulou 64', 'פרסקבופולו 64'),
      ('בוקרשט', 'Smardan 18', 'סמרדן 18'), ('בוקרשט', 'Vasile Lascar 6', 'וסילה לסקר 6'),
      ('בוקרשט', 'Vasile Lascar 23-25', 'וסילה לסקר 23-25'), ('בוקרשט', 'Vasile Lascar 100', 'וסילה לסקר 100'),
      ('בוקרשט', 'Beldiman', 'בלדימן'), ('בוקרשט', 'Alexandru Beldiman 1', 'אלכסנדרו בלדימן 1'),
      ('בוקרשט', 'Boteanu 3A', 'בוטאנו 3א'), ('בוקרשט', 'Brezoianu', 'ברזויאנו'), ('בוקרשט', 'Ion Brezoianu 38A', 'ברזויאנו 38א'),
      ('בוקרשט', 'Carol I 47', 'קרול הראשון 47'), ('בוקרשט', 'Cavafii Vechi 17', 'קאבאפי וקי 17'), ('בוקרשט', 'Covaci 10', 'קובאץ'' 10'),
      ('בוקרשט', 'Ghica', 'גיקה'), ('בוקרשט', 'Ion Ghica 1', 'יון גיקה 1'), ('בוקרשט', 'Maria Rosetti 36', 'מריה רוזטי 36'),
      ('בוקרשט', 'Nicolae Balcescu 32-34', 'ניקולאה בלצ''סקו 32-34'), ('בוקרשט', 'Calea Mosilor 96', 'מושילור 96'),
      ('בוקרשט', 'Dimitrie Bolintineanu 5', 'בולינטינאנו 5'), ('בוקרשט', 'Dionisie Lupu 53', 'דיוניסיה לופו 53'),
      ('בוקרשט', 'Gh Magheru 12-14', 'מגרו 12-14'), ('בוקרשט', 'Gh Magheru 29', 'מגרו 29'), ('בוקרשט', 'Grivitei 33', 'גריביצ''י 33'),
      ('בוקרשט', 'Intrarea Victor Eftimiu 9', 'ויקטור אפטימיו 9'), ('בוקרשט', 'Mircea Vulcanescu', 'מירצ''ה וולקנסקו'),
      ('בוקרשט', 'Plevnei 1, sc1, et 4, ap 12', 'פלבניי 1'), ('בוקרשט', 'Regina Maria 74', 'רג''ינה מריה 74'),
      ('בוקרשט', 'Sipotul Fantanilor 5', 'שיפוטול פנטנילור 5')
     ) v(city, name, he)
where c.id = b.city_id and c.name_he = v.city and b.name = v.name;

-- The bot's label: the Hebrew name first; a numbered building as project + number.
create or replace function app.team_bot_label(p_property uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when b.name ~ '^[0-9.]+$' and j.id is not null then coalesce(j.name_he, j.name) || ' ' || b.name
              else coalesce(nullif(b.name_he, ''), nullif(b.address, ''), b.name) end
         || ', דירה ' || p.unit_no || ' · ' || c.name_he
  from app.properties p join app.buildings b on b.id = p.building_id join app.cities c on c.id = b.city_id
  left join app.projects j on j.id = b.project_id
  where p.id = p_property
$$;

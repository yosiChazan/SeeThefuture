-- A free-text relation between two linked clients (SPEC decision 278): beside spouse,
-- partner and authorized person, "other" with the words the user typed (father,
-- son-in-law, uncle...). The card shows only those words.
alter table app.party_links add column relation_label text;
alter table app.party_links drop constraint party_links_relation_check;
alter table app.party_links add constraint party_links_relation_check
  check (relation in ('spouse', 'partner', 'authorized', 'other'));
alter table app.party_links add constraint party_links_relation_label_check
  check ((relation = 'other') = (nullif(btrim(relation_label), '') is not null));

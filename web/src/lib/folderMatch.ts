// Where the folders of a country's Drive go (SPEC decision 217): every folder of the ZIP, at any
// depth, is read for a client's name and a building's name. A folder takes the nearest answer
// along its path, so "נכסים שנרכשו / AKADIMOS BUILDING / לקוח הלל מטלין" is that client's
// apartment in Akadimos, and its subfolders go there too. Pure, tested; the screen asks about the
// rest, folder by folder.

export interface MatchClient { id: string; names: string[] }
export interface MatchProperty { id: string; building: string; unit: string; owners: string[] }
// A project is only chosen by hand (decision 288); the names on the path never point to one.
export type Target = { kind: 'property' | 'party' | 'project'; id: string };
export interface Decision {
  target: Target | null;
  sure: boolean;
  why: string;
  options: Target[];          // what to offer when unsure
}

// Hebrew and Latin names compared without punctuation, quotes or case ("ג'ייקוב" = "גייקוב").
export const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[\u0591-\u05C7'"\u05F3\u05F4`\u2019]/g, '').replace(/[_.,()\-\u2013/]/g, ' ').replace(/\s+/g, ' ').trim();
const words = (s: string) => norm(s).split(' ').filter((w) => w.length >= 2);

// A client named in a folder: every word of one of their names, or their family name and
// another word (first name or nickname) when it is unique enough. "לקוח בנימין גייקוב" →
// בנימין ג'ייקוב.
export function clientsIn(segment: string, clients: MatchClient[]): { id: string; full: boolean }[] {
  const seg = ` ${norm(segment)} `;
  const out: { id: string; full: boolean }[] = [];
  for (const c of clients) {
    let best: boolean | null = null;
    for (const n of c.names) {
      const ws = words(n);
      if (ws.length < 2) continue;
      if (ws.every((w) => seg.includes(` ${w} `))) { best = true; break; }
      if (seg.includes(` ${ws[ws.length - 1]} `) && ws[ws.length - 1].length >= 3) best = best ?? false;
    }
    if (best !== null) out.push({ id: c.id, full: best });
  }
  // A full name beats a family name alone.
  return out.some((x) => x.full) ? out.filter((x) => x.full) : out;
}

// A building named in a folder: a word of its name of at least 4 letters, Latin, the same or
// sharing the first five letters ("SONERIU" ↔ Soneriou, "DERIGNI" ↔ Derigny 40).
export function buildingsIn(segment: string, buildings: string[]): string[] {
  const seg = words(segment).filter((w) => /^[a-z]{4,}$/.test(w));
  return buildings.filter((b) => words(b).filter((w) => /^[a-z]{4,}$/.test(w))
    .some((w) => seg.some((s) => s === w || (s.length >= 5 && w.length >= 5 && s.slice(0, 5) === w.slice(0, 5)))));
}

// "דירה 4", "4A", "GF1", "1 FRONT": an apartment of the building named in the folder.
function unitIn(segment: string, units: string[]): string | null {
  const seg = ` ${norm(segment)} `;
  const hits = units.filter((u) => seg.includes(` ${norm(u)} `));
  return hits.length === 1 ? hits[0] : null;
}

export function decide(path: string[], clients: MatchClient[], properties: MatchProperty[]): Decision {
  const buildings = [...new Set(properties.map((p) => p.building))];
  let client: { id: string; full: boolean }[] = [];
  let building: string[] = [];
  let unit: string | null = null;
  for (const seg of path) {
    const c = clientsIn(seg, clients);
    if (c.length) client = c;
    const b = buildingsIn(seg, buildings);
    if (b.length) { building = b; unit = null; }
    if (building.length === 1) unit = unitIn(seg, properties.filter((p) => p.building === building[0]).map((p) => p.unit)) ?? unit;
  }
  const prop = (p: MatchProperty): Target => ({ kind: 'property', id: p.id });
  const party = (id: string): Target => ({ kind: 'party', id });
  const inBuilding = properties.filter((p) => building.includes(p.building));

  if (building.length === 1 && unit) {
    const p = inBuilding.find((x) => x.unit === unit)!;
    return { target: prop(p), sure: true, why: `${p.building} ${p.unit}`, options: [] };
  }
  if (client.length === 1) {
    const id = client[0].id;
    const theirs = (building.length ? inBuilding : properties).filter((p) => p.owners.includes(id));
    if (building.length && theirs.length === 1) return { target: prop(theirs[0]), sure: client[0].full, why: 'הלקוח והבניין בנתיב', options: client[0].full ? [] : [prop(theirs[0]), party(id)] };
    // A client's own folder (taxes, purchase papers…): their card.
    return { target: party(id), sure: client[0].full && !building.length, why: 'שם הלקוח בנתיב', options: [party(id), ...theirs.map(prop)] };
  }
  if (client.length > 1) return { target: null, sure: false, why: 'כמה לקוחות מתאימים', options: client.map((c) => party(c.id)) };
  if (building.length) return { target: null, sure: false, why: `בניין ${building.join(' / ')} בלי דירה`, options: inBuilding.map(prop) };
  return { target: null, sure: false, why: 'לא זוהה לקוח או נכס', options: [] };
}

// A person's document type from its folder and name (decision 216/217).
export function partyDocType(path: string, guessed: string): string {
  if (/(ת["״]?ז|תעודת זהות|ספח|id card|\bid\b)/i.test(path)) return 'id_card';
  return ({ passport: 'passport', poa: 'poa' } as Record<string, string>)[guessed] ?? 'attachment';
}

// The folders of a list of file paths, each with how many files are in it and under it.
export interface FolderNode { path: string; depth: number; own: number; total: number }
export function folderList(files: string[]): FolderNode[] {
  const m = new Map<string, FolderNode>();
  for (const f of files) {
    const parts = f.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join('/');
      const n = m.get(p) ?? m.set(p, { path: p, depth: i - 1, own: 0, total: 0 }).get(p)!;
      n.total++;
      if (i === parts.length) n.own++;
    }
  }
  return [...m.values()].sort((a, b) => a.path.localeCompare(b.path, 'he', { numeric: true }));
}

// The inbox of a country, as an entity id (the same as app.inbox_id in the database).
export const inboxId = (country: string) => `00000000-0000-4000-8000-${(country.charCodeAt(0) * 256 + country.charCodeAt(1)).toString(16).padStart(12, '0')}`;

// When a folder is given to a card, its files keep the path from that folder down, so the card
// shows the folder as it was ("לקוח X/ארנונה/a.pdf" given as "לקוח X" → "לקוח X/ארנונה/a.pdf").
export function pathUnder(filePath: string, folder: string): string {
  const parent = folder.split('/').slice(0, -1).join('/');
  return parent && filePath.startsWith(`${parent}/`) ? filePath.slice(parent.length + 1) : filePath;
}

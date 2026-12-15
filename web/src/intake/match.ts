import type { PropertyHint } from './types.ts';

export interface PropertyForMatch {
  id: string;
  unit_no: string;
  country_code: string;
  building: string;
  project: string | null;
  owners: string[];
}

export interface Match {
  propertyId: string | null;
  note?: string;                 // shown to the reviewer next to the match
  candidates: string[];          // property ids worth offering when unmatched
}

export const tokens = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter((t) => t.length >= 3);

export function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}

// Names are transliterated differently by every source: Weisberg / Vaisberg,
// Tzwigel / Zwiegel, Kapolnik / Kopilnik. One close token is enough.
export function sameOwner(a: string, b: string): boolean {
  return tokens(a).some((x) => tokens(b).some((y) => distance(x, y) <= Math.max(1, Math.floor(Math.max(x.length, y.length) * 0.3))));
}

// Romania: "Vasile Lascar 6" apt 6 lot 1 ↔ building "Vasile Lascar 6", unit "6-1";
// "Balcescu 32 34" apt 17 lot 1 ↔ "Nicolae Balcescu 32-34", "17-LOT1-BIG";
// "Covaci 10" lot 1 ↔ "Covaci 10", "8-LOT1-SMALL". Only the owner's properties count.
function streetMatches(hint: PropertyHint, p: PropertyForMatch): boolean {
  // Street words only: house numbers ("38A") and short words differ between sources,
  // and one shared word is enough ("Ion Ghica 1" ↔ "Ghica").
  const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => /^[a-z]/.test(w) && w.length >= 4);
  const building = words(p.building);
  if (!words(hint.street!).some((w) => building.some((b) => b === w || b.startsWith(w.slice(0, 5)) || w.startsWith(b.slice(0, 5))))) return false;
  const [apt, ...rest] = p.unit_no.split('-');
  if (hint.unit && apt.toLowerCase() !== hint.unit.toLowerCase()) return false;
  // Lots rented together ("1+2") are booked on the first one.
  const lot = hint.lot?.split('+')[0];
  if (lot && !rest.some((x) => x.replace(/^lot/i, '') === lot)) return false;
  return true;
}

// Tenants: two names are the same person when at least two of their words match
// (one, if a name has a single word). "Popa Valentina" and "Popa Roberta" share only
// the surname and are two tenants of the same house.
export function sameTenant(a: string, b: string): boolean {
  const ta = tokens(a); const tb = tokens(b);
  const close = (x: string, y: string) => distance(x, y) <= Math.max(1, Math.floor(Math.max(x.length, y.length) * 0.3));
  const hits = ta.filter((x) => tb.some((y) => close(x, y))).length;
  return hits >= Math.min(2, ta.length, tb.length) && hits > 0;
}

// 1. a name the source used before (external_refs) wins;
// 2. otherwise same apartment number (and project), then the owner's name decides,
//    preferring the same building. A building that differs is matched with a note.
export function matchProperty(hint: PropertyHint, country: string, properties: PropertyForMatch[], known: Map<string, string>): Match {
  const remembered = known.get(hint.ref);
  if (remembered) return { propertyId: remembered, candidates: [] };

  if (hint.street) {
    const mine = properties.filter((p) => p.country_code === country && (!hint.owner || p.owners.some((o) => sameOwner(o, hint.owner!))));
    const hits = mine.filter((p) => streetMatches(hint, p));
    if (hits.length === 1) {
      return { propertyId: hits[0].id, candidates: [], note: hint.lot?.includes('+') ? `יחידות ${hint.lot} מושכרות יחד; נרשם על הראשונה` : undefined };
    }
    // The owner's only apartment with that number, in another building: most likely the
    // same apartment recorded under the wrong building. Matched, and flagged.
    const sameUnit = mine.filter((p) => hint.unit && p.unit_no.split('-')[0].toLowerCase() === hint.unit.toLowerCase());
    if (!hits.length && sameUnit.length === 1) {
      return { propertyId: sameUnit[0].id, candidates: [], note: `בדוח "${hint.street}", במערכת "${sameUnit[0].building}": לבדוק את הבניין` };
    }
    return { propertyId: null, candidates: (hits.length ? hits : mine).map((p) => p.id) };
  }

  const inProject = properties.filter((p) => p.country_code === country && p.unit_no === hint.unit
    && (!hint.project || (p.project ?? '').toLowerCase() === hint.project.toLowerCase()));
  const byOwner = hint.owner ? inProject.filter((p) => p.owners.some((o) => sameOwner(o, hint.owner!))) : [];
  const pick = (list: PropertyForMatch[]) => {
    const sameBuilding = list.filter((p) => p.building === hint.building);
    return sameBuilding.length === 1 ? sameBuilding[0] : list.length === 1 ? list[0] : null;
  };

  const found = pick(byOwner) ?? (hint.owner ? null : pick(inProject));
  if (found) {
    return {
      propertyId: found.id, candidates: [],
      note: hint.building && found.building !== hint.building ? `בניין ${hint.building} בדוח, ${found.building} במערכת` : undefined,
    };
  }
  return { propertyId: null, candidates: (byOwner.length ? byOwner : inProject).map((p) => p.id) };
}

import { distance, tokens } from '../intake/match.ts';
import type { Country } from './types';

// Tax numbers from documents already in the system (decision 288): files whose name says they
// are a tax document (Greek "… TAX.pdf", Romanian NIF certificates…). The AI reads each one and
// returns the number and the holder's name; the office confirms each before it is saved.

export const TAX_FILE = /(^|[^a-z])(nif|afm|tin|cif|fiscal|tax|taxis|ipn|inn)([^a-z]|$)|αφμ|ΑΦΜ|ІПН|РНОКПП/i;

// Words in a file name that are not part of the person's name.
const NOISE = new Set(['tax', 'taxes', 'income', 'note', 'notes', 'declaration', 'invoice', 'nif', 'afm', 'tin', 'cif', 'fiscal', 'pdf', 'jpg', 'jpeg', 'png',
  'scan', 'scanned', 'copy', 'certificate', 'certificat', 'number', 'the', 'and', 'office', 'for', 'amounts', 'pay', 'mor', 'new', 'final']);

export const nameFromFile = (file: string) =>
  file.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_\-.]+/g, ' ').replace(/\b(fy)?\d+\b/gi, ' ')
    .split(/\s+/).filter((w) => w && !NOISE.has(w.toLowerCase())).join(' ');

export interface ClientForTax { id: string; names: string[]; countries: Country[] }

const close = (x: string, y: string) => distance(x, y) <= Math.max(1, Math.floor(Math.max(x.length, y.length) * 0.25));

// How many words of the name match a word of the client's names (each counted once).
function score(name: string, c: ClientForTax): number {
  const want = [...new Set(tokens(name))];
  const have = [...new Set(c.names.flatMap(tokens))];
  return want.filter((w) => have.some((h) => close(w, h))).length;
}

// The client a name belongs to: the best score, at least two words (or one, when the name has
// one word), and no tie. Among equals, a client with an apartment in the document's country wins.
export function matchClient(names: string[], country: Country, clients: ClientForTax[]): { id: string | null; candidates: string[] } {
  const scored = clients.map((c) => ({ c, s: Math.max(0, ...names.filter(Boolean).map((n) => score(n, c))) + (c.countries.includes(country) ? 0.5 : 0) }))
    .filter((x) => x.s >= 1).sort((a, b) => b.s - a.s);
  const need = Math.min(2, Math.max(1, ...names.map((n) => tokens(n).length)));
  const top = scored[0];
  const sure = top && top.s >= need && (!scored[1] || scored[1].s < top.s);
  return { id: sure ? top.c.id : null, candidates: scored.slice(0, 5).map((x) => x.c.id) };
}

// The Greek AFM: 9 digits, the last a check digit.
export function validAfm(s: string): boolean {
  if (!/^\d{9}$/.test(s) || s === '000000000') return false;
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(s[i]) * 2 ** (8 - i);
  return (sum % 11) % 10 === Number(s[8]);
}

// A warning when a number does not look like its country's tax number; null when it does.
export function taxIdWarning(country: Country, raw: string): string | null {
  const s = raw.replace(/[\s.-]/g, '');
  if (!s) return null;
  if (country === 'GR') return validAfm(s) ? null : 'AFM הוא 9 ספרות עם ספרת ביקורת';
  if (country === 'RO') return /^\d{13}$/.test(s) || /^(RO)?\d{2,10}$/i.test(s) ? null : 'NIF ברומניה: 13 ספרות';
  if (country === 'UA') return /^\d{10}$/.test(s) ? null : 'ІПН: 10 ספרות';
  return /^\d{9}$|^\d{11}$/.test(s) ? null : 'מספר מס בגאורגיה: 9 או 11 ספרות';
}

// The question to the AI, and reading its answer (JSON, possibly wrapped in text or a code block).
export const QUESTION = 'Find the tax identification number of the person or company in this document (Greek AFM/ΑΦΜ, Romanian NIF/CNP for tax, Ukrainian ІПН/РНОКПП, Georgian TIN). Reply with JSON only, no other text: {"tax_id": "digits as written, or null", "country": "GR|RO|UA|GE or null", "holder": "the holder\'s full name in Latin letters as written, or null"}. If there are several people, give the main taxpayer.';

export interface TaxAnswer { tax_id: string | null; country: Country | null; holder: string | null }

export function parseAnswer(text: string): TaxAnswer | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    const id = typeof o.tax_id === 'string' && o.tax_id.trim() && o.tax_id !== 'null' ? o.tax_id.replace(/[\s.]/g, '') : null;
    const country = ['GR', 'RO', 'UA', 'GE'].includes(o.country) ? (o.country as Country) : null;
    return { tax_id: id, country, holder: typeof o.holder === 'string' && o.holder.trim() && o.holder !== 'null' ? o.holder.trim() : null };
  } catch { return null; }
}

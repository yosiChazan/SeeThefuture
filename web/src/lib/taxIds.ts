import type { Country } from './types';

// A client's tax numbers, one per country (decision 287), in app.party_tax_ids.
export interface TaxId { country_code: Country; tax_id: string }

// What each country calls the number, shown next to the country's name.
// Same order as COUNTRIES in format.ts (not imported, so the unit tests run in plain Node).
const COUNTRIES: Country[] = ['UA', 'RO', 'GE', 'GR'];

export const TAX_ID_NAME: Record<Country, string> = { RO: 'NIF', GR: 'AFM', UA: 'ІПН', GE: 'TIN' };

export const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

// The rows a form starts with: the saved numbers, then an empty row for each other country
// where the client owns an apartment, in the usual order of countries.
export function formRows(saved: TaxId[], owned: Country[]): { country: Country; value: string }[] {
  const have = new Map(saved.map((t) => [t.country_code, t.tax_id]));
  const want = new Set<Country>([...have.keys(), ...owned]);
  return COUNTRIES.filter((c) => want.has(c)).map((c) => ({ country: c, value: have.get(c) ?? '' }));
}

// What to write: the countries to upsert (new or changed) and the countries to delete (cleared).
export function taxIdChanges(saved: TaxId[], rows: { country: Country | null; value: string }[]) {
  const next = new Map<Country, string>();
  for (const r of rows) if (r.country && clean(r.value)) next.set(r.country, clean(r.value));
  const before = new Map(saved.map((t) => [t.country_code, t.tax_id]));
  return {
    upsert: [...next].filter(([c, v]) => before.get(c) !== v).map(([country_code, tax_id]) => ({ country_code, tax_id })),
    remove: [...before.keys()].filter((c) => !next.has(c)),
  };
}

// Two rows of the same country: the form does not save.
export const duplicateCountry = (rows: { country: Country | null }[]) => {
  const seen = new Set<Country>();
  return rows.some((r) => r.country && (seen.has(r.country) || !seen.add(r.country)));
};

// In the usual order of countries.
export const sortTaxIds = (l: TaxId[]) => [...l].sort((a, b) => COUNTRIES.indexOf(a.country_code) - COUNTRIES.indexOf(b.country_code));

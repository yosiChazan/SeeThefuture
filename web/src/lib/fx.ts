// The currency calculator (decision 338): pure parts, tested. It only shows numbers; nothing in
// the ledger is converted by it (SPEC §6.2).
import type { Currency } from './types';

// Rates as the NBU publishes them: hryvnias for one unit of each currency (UAH itself is 1).
export type Rates = Partial<Record<Currency, number>>;

// An amount in one currency in another, through the hryvnia. Null when a rate is missing.
export function convert(amount: number, from: Currency, to: Currency, rates: Rates): number | null {
  const a = from === 'UAH' ? 1 : rates[from], b = to === 'UAH' ? 1 : rates[to];
  if (!a || !b) return null;
  return (amount * a) / b;
}

// Words and signs next to a number that say its currency.
const WORDS: [RegExp, Currency][] = [
  [/₪|ש"ח|ש״ח|שח|שקל|ils|nis/i, 'ILS'],
  [/\$|usd|דולר/i, 'USD'],
  [/€|eur|יורו/i, 'EUR'],
  [/₴|uah|грн|hrn|גריבנ|הריבנ/i, 'UAH'],
  [/\blei\b|\bron\b|לאו|ליי|lei/i, 'RON'],
  [/₾|gel|לארי/i, 'GEL'],
];

// The number in a piece of marked text, with its currency when one is written beside it:
// "1,234.50 ₪", "€ 300", "12 500,75 lei", "-40$". Null when the text is not one amount.
export function parseAmount(text: string): { amount: number; currency: Currency | null } | null {
  const t = text.replace(/[\u200e\u200f\u2066-\u2069\u202a-\u202e]/g, '').trim();
  if (!t || t.length > 40) return null;
  const m = t.match(/-?\d[\d\s\u00a0\u202f,.'’]*/g);
  if (!m || m.length !== 1) return null;
  const rest = t.replace(m[0], ' ').replace(/[-−()\s:]/g, '');
  let currency: Currency | null = null;
  for (const [re, c] of WORDS) if (re.test(rest)) { currency = c; break; }
  if (rest && !currency) return null;   // other words: not an amount
  const neg = /^-|−|\(/.test(t);
  let s = m[0].replace(/^-/, '').replace(/[\s\u00a0\u202f'’]/g, '').replace(/[,.]$/, '');
  const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
  if (lc >= 0 && ld >= 0) {
    // Both: the last one is the decimal point.
    s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lc >= 0) {
    // Only commas: thousands when every group after one has three digits, else a decimal comma.
    s = /^\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : (s.split(',').length === 2 ? s.replace(',', '.') : '');
  } else if ((s.match(/\./g) ?? []).length > 1) {
    s = /^\d{1,3}(\.\d{3})+$/.test(s) ? s.replace(/\./g, '') : '';
  }
  const n = Number(s);
  if (!s || !Number.isFinite(n)) return null;
  return { amount: neg ? -n : n, currency };
}

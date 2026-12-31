import type { Currency } from '../lib/types';
import { lineText, type PdfLine } from './pdflines.ts';
import { FormatError } from './types.ts';
import type { XlsValue } from './xls.ts';

// A Libra Internet Bank account statement ("EXTRAS CONT", PDF or the .xls export of Libra Internet Banking),
// read to verify transfers to an owner (SPEC decision 293). Nothing is posted from it: each
// credit is evidence that a transfer the manager reported reached the owner's account.
//
// The layout, as the bank prints it:
//   Cont IBAN: <IBAN>                <HOLDER NAME>
//   Moneda: RON
//   Perioada extras: 01/06/2026 - 23/09/2026
//   SOLD INITIAL                                              5,742.66
//   Data  Descriere operatiune               Data Operare  Debit  Credit  Sold
//   09/06/2026  Tranzactie Platitor: EDEN INVESTMENTS  09/06/2026  0.00  280.60
//               IMPEX SRL RO17RZBR...
//               Detalii: chirie Smardan18 - ap.53 ctr. 588
//               iun.2026 (FT261601TNW2)
//   09/06/2026                               Sold nou/New balance        6,018.26
//   RULAJ                                       20.00   1462.80
//   SOLD FINAL                                                7185.46
// Every movement is checked against the balances the bank prints; when they do not add up
// the layout is not the one this reads, and nothing is used (FormatError).

export interface StatementLine {
  date: string;          // YYYY-MM-DD, the booking date ("Data")
  amount: number;        // credit positive, debit negative
  description: string;   // the whole text, as printed
  payer: string | null;  // "Platitor: <name> <IBAN>"
  payerIban: string | null;
  details: string | null;// "Detalii: ..." without the bank reference
  ref: string | null;    // the bank's reference, e.g. FT261601TNW2
  internal: boolean;     // a currency exchange between the owner's own accounts ("... din vanzare FX")
}

export interface Statement {
  iban: string;
  holder: string;
  currency: Currency;
  from: string;
  to: string;
  opening: number;
  closing: number;
  lines: StatementLine[];
}

const DATE = /^(\d{2})\/(\d{2})\/(\d{4})$/;
const AMOUNT = /^-?[\d,]+\.\d{2}$/;
// Anchored: a transfer's own details can name the bank ("... in fata Libra Internet Bank S.A.").
const FOOTER = /^LIBRA INTERNET BANK S\.A\.|^Pagina \d+ din \d+|Phoenix Tower|^Swift:|^Aut\. BNR|^Capital social|^Data Descriere operatiune|^Operare$/i;
const CURRENCIES: Currency[] = ['RON', 'EUR', 'USD'] as Currency[];

const iso = (d: string) => { const m = DATE.exec(d.trim()); if (!m) throw new FormatError(`תאריך לא צפוי בדף החשבון: ${d}`); return `${m[3]}-${m[2]}-${m[1]}`; };
const num = (s: string) => { if (!AMOUNT.test(s.trim())) throw new FormatError(`סכום לא צפוי בדף החשבון: ${s}`); return Number(s.replace(/,/g, '')); };
const cents = (n: number) => Math.round(n * 100);

// The value printed after a label on the same line ("Moneda:" -> "RON").
function after(lines: PdfLine[], label: RegExp): { line: PdfLine; i: number } | null {
  for (const line of lines) {
    const i = line.cells.findIndex((c) => label.test(c.s));
    if (i >= 0) return { line, i };
  }
  return null;
}

function field(lines: PdfLine[], label: RegExp, what: string): string {
  const hit = after(lines, label);
  const v = hit?.line.cells[hit.i + 1]?.s;
  if (!v) throw new FormatError(`בדף החשבון חסר ${what}. זה לא דף חשבון של Libra במבנה המוכר.`);
  return v.trim();
}

export function isLibraStatement(lines: PdfLine[]): boolean {
  return lines.some((l) => /EXTRAS CONT/.test(lineText(l))) && lines.some((l) => /LIBRA INTERNET BANK/i.test(lineText(l)));
}

export function parseLibra(lines: PdfLine[]): Statement {
  if (!isLibraStatement(lines)) throw new FormatError('הקובץ לא נראה כמו דף חשבון של Libra Internet Bank (חסרים "EXTRAS CONT" או שם הבנק).');
  const iban = field(lines, /^Cont IBAN:?$/i, 'מספר החשבון (IBAN)').replace(/\s/g, '');
  if (!/^RO\d{2}[A-Z]{4}[0-9A-Z]{16}$/.test(iban)) throw new FormatError(`מספר חשבון לא צפוי: ${iban}`);
  const ibanHit = after(lines, /^Cont IBAN:?$/i)!;
  const holder = ibanHit.line.cells.slice(ibanHit.i + 2).map((c) => c.s).join(' ').trim();
  const currency = field(lines, /^Moneda:?$/i, 'המטבע') as Currency;
  if (!CURRENCIES.includes(currency)) throw new FormatError(`מטבע לא מוכר בדף החשבון: ${currency}`);
  const period = /^(\S+)\s*-\s*(\S+)$/.exec(field(lines, /^Perioada extras:?$/i, 'תקופת הדף'));
  if (!period) throw new FormatError('תקופת הדף לא במבנה המוכר');
  const from = iso(period[1]); const to = iso(period[2]);

  const start = lines.findIndex((l) => l.cells[0]?.s === 'SOLD INITIAL');
  const rulaj = lines.findIndex((l) => l.cells[0]?.s === 'RULAJ');
  const final = lines.findIndex((l) => l.cells[0]?.s === 'SOLD FINAL');
  if (start < 0 || rulaj < start || final < rulaj) throw new FormatError('בדף החשבון חסרים SOLD INITIAL, RULAJ או SOLD FINAL.');
  const opening = num(lines[start].cells.at(-1)!.s);
  const closing = num(lines[final].cells.at(-1)!.s);
  const totals = lines[rulaj].cells.slice(1).map((c) => num(c.s));
  if (totals.length !== 2) throw new FormatError('שורת RULAJ לא במבנה המוכר (חובה וזכות).');

  // The description column starts where its header does; continuation lines sit there.
  const header = lines.slice(start, rulaj).find((l) => l.cells.some((c) => /^Descriere/.test(c.s)));
  if (!header) throw new FormatError('חסרה כותרת הטבלה (Descriere operatiune).');
  const descX = header.cells.find((c) => /^Descriere/.test(c.s))!.x;
  const opX = header.cells.find((c, i) => i > 0 && /^Data( Operare)?$/.test(c.s))?.x ?? Infinity;

  const out: StatementLine[] = [];
  let balance = cents(opening);
  let debit = 0; let credit = 0;
  let current: { line: StatementLine; text: string[] } | null = null;
  const close = () => {
    if (!current) return;
    const text = current.text.join(' ').replace(/\s+/g, ' ').trim();
    const l = current.line;
    l.description = text;
    const ref = [...text.matchAll(/\((FT[0-9A-Z]+)\)/g)].at(-1);
    l.ref = ref ? ref[1] : null;
    const payer = /Platitor:\s*(.+?)\s+([A-Z]{2}\d{2}[0-9A-Z]{10,30})\b/.exec(text);
    l.payer = payer ? payer[1].trim() : (/Platitor:\s*(.+?)(?:\s+Detalii:|\s+\(FT|$)/.exec(text)?.[1].trim() ?? null);
    l.payerIban = payer ? payer[2] : null;
    const det = /Detalii:\s*(.+?)\s*(?:\(FT[0-9A-Z]+\))?\s*$/.exec(text);
    l.details = det ? det[1].trim() : null;
    l.internal = /^(Creditare|Debitare) din (vanzare|cumparare) FX/i.test(text);
    out.push(l);
    current = null;
  };

  for (const line of lines.slice(start + 1, rulaj)) {
    const text = lineText(line);
    const first = line.cells[0];
    if (FOOTER.test(text) || line.cells.every((c) => FOOTER.test(c.s))) { close(); continue; }
    if (first && DATE.test(first.s) && line.cells.some((c) => /^Sold nou/i.test(c.s))) {
      close();
      const printed = cents(num(line.cells.at(-1)!.s));
      if (printed !== balance) throw new FormatError(`היתרה בדף החשבון ב-${first.s} (${line.cells.at(-1)!.s}) לא תואמת לתנועות שנקראו. ייתכן שהמבנה השתנה; לא נקרא כלום.`);
      continue;
    }
    if (first && DATE.test(first.s) && first.x < descX) {
      close();
      const amounts = line.cells.filter((c) => c.x > descX && AMOUNT.test(c.s));
      if (amounts.length !== 2) throw new FormatError(`בשורה מ-${first.s} לא נמצאו סכום חובה וסכום זכות.`);
      const d = cents(num(amounts[0].s)); const c = cents(num(amounts[1].s));
      debit += d; credit += c; balance += c - d;
      const desc = line.cells.filter((x) => x.x >= descX - 2 && x.x < opX - 2 && !AMOUNT.test(x.s)).map((x) => x.s);
      current = { line: { date: iso(first.s), amount: (c - d) / 100, description: '', payer: null, payerIban: null, details: null, ref: null, internal: false }, text: desc };
      continue;
    }
    // A continuation of the description: only text in the description column.
    if (current && line.cells.every((c) => c.x >= descX - 2 && c.x < opX - 2)) { current.text.push(text); continue; }
    if (current) close();
  }
  close();

  if (balance !== cents(closing)) throw new FormatError(`סכום התנועות בדף החשבון לא מגיע ליתרת הסגירה (${closing}). לא נקרא כלום.`);
  if (debit !== cents(totals[0]) || credit !== cents(totals[1])) throw new FormatError('סך החובה והזכות שנקראו לא תואם לשורת RULAJ בדף החשבון. לא נקרא כלום.');
  return { iban, holder, currency, from, to, opening, closing, lines: out };
}

// The .xls export has the same rows and columns as the PDF, one cell per column. Each row
// becomes a line, its cells placed by column, numbers written as the PDF prints them.
export function linesFromRows(rows: XlsValue[][]): PdfLine[] {
  return rows.map((row, r) => ({
    page: 1, y: -r,
    cells: row.flatMap((v, c) => (v == null || v === '' ? [] : [{ x: c * 20, s: typeof v === 'number' ? v.toFixed(2) : String(v).trim() }])),
  })).filter((l) => l.cells.length);
}

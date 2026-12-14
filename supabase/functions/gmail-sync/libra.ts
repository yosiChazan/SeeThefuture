// Reads a Libra Internet Bank credit notice ("Incasare noua … la Libra Internet Bank"), SPEC decision 279.
// Pure functions: shared by the Edge Function (Deno) and its unit test (node --test).

export interface LibraCredit {
  holder: string;          // the account holder, as the bank writes it ("POPESCU ION")
  amount: number;
  currency: string;        // 'RON', 'EUR', …
  receivedOn: string;      // ISO date
  payer: string | null;    // name only; the payer's IBAN is dropped
  details: string | null;  // the payer's text ("chirie Exemplu 1 - ap.7 ctr. 624 dec.2026")
  reference: string | null;
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

// HTML (or plain text) to one line of text.
export function toText(s: string): string {
  return s
    .replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
      if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[*|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// "4547.16", "4,547.16" or "4.547,16" → 4547.16
export function parseAmount(s: string): number {
  const t = s.trim();
  const lastDot = t.lastIndexOf('.'), lastComma = t.lastIndexOf(',');
  const dec = lastComma > lastDot && t.length - lastComma <= 3 ? ',' : '.';
  const n = Number(dec === ',' ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, ''));
  if (!Number.isFinite(n)) throw new Error(`amount: ${s}`);
  return Math.round(n * 100) / 100;
}

// null when the text is not a Libra credit notice.
export function parseLibraCredit(body: string): LibraCredit | null {
  const t = toText(body);
  if (!/incasare noua/i.test(t)) return null;
  const holder = t.match(/In atentia:\s*(.+?)\s+Stimate client/i)?.[1];
  const value = t.match(/in valoare de\s+([\d.,]+)\s+([A-Z]{3})/i);
  const date = t.match(/primita in data de\s+(\d{2})\/(\d{2})\/(\d{4})/i);
  if (!holder || !value || !date) return null;
  const after = t.split(/Platitor:/i)[1] ?? '';
  const payer = after ? after.split(/\s+Detalii:/i)[0].replace(/\s*\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b.*$/, '').trim() || null : null;
  const details = after.match(/Detalii:\s*(.+?)\s*(?:Pentru detalii|$)/i)?.[1]?.trim() || null;
  return {
    holder: holder.trim().toUpperCase(),
    amount: parseAmount(value[1]),
    currency: value[2].toUpperCase(),
    receivedOn: `${date[3]}-${date[2]}-${date[1]}`,
    payer,
    details,
    reference: t.match(/Referinta:\s*([A-Z0-9]+)/i)?.[1] ?? null,
  };
}

// Is this credit one of the manager's transfers? payers: name fragments, e.g. ['EDEN INVESTMENTS', 'LIAD'].
export function fromPayers(c: LibraCredit, payers: string[]): boolean {
  const p = (c.payer ?? '').toUpperCase();
  return payers.some((x) => x.trim() && p.includes(x.trim().toUpperCase()));
}

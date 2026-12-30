import dayjs from 'dayjs';
import type { Country, Currency, Lease, Ownership, Property } from './types';

export const COUNTRY_HE: Record<Country, string> = { UA: 'אוקראינה', RO: 'רומניה', GE: 'גאורגיה', GR: 'יוון' };
export const COUNTRIES: Country[] = ['UA', 'RO', 'GE', 'GR'];

export { STATUS_COLOR, STATUS_HE, statusLabel, statusOptions } from './propertyStatuses';   // decision 276

// Every currency is shown on its own (SPEC §6.2); amounts are never converted.
export const CURRENCY_SIGN: Record<Currency, string> = { ILS: '₪', USD: '$', EUR: '€', UAH: '₴', RON: 'lei', GEL: '₾' };
export const CURRENCIES = Object.keys(CURRENCY_SIGN) as Currency[];

export const ACCOUNT_KIND_HE: Record<string, string> = {
  rent_pool: 'שכירות אצל המנהל (מירח)', expense_pool: 'הקופה הקטנה (הוצאות בניין)', manager_cash: 'קופה אצל מנהל',
  hotel_balance: 'יתרה במלון', client_bank: 'חשבון בנק של הלקוח', company: 'חשבון חברה', legacy_card: 'כרטיס ישן',
  deposit_held: 'פיקדון שוכר אצל המנהל',
  // A loan from the office (decision 305): on the client's side, held by the office, negative = owed;
  // on the office's side, held by the client, positive = owed to the office.
  loan: 'הלוואה',
};

export const CATEGORY_HE: Record<string, string> = {
  rent: 'שכירות', mgmt_fee: 'דמי ניהול מנהל', office_fee: 'דמי ניהול משרד', fee: 'דמי ניהול', utilities: 'חשבונות', building_fees: 'הוצאות בניין', legal_fees: 'שכ"ט עו"ד',
  repair: 'תיקונים', brokerage: 'תיווך', fx: 'המרת מטבע', deposit: 'פיקדון', opening_balance: 'יתרת פתיחה', vat: 'מע"מ',
  transfer: 'העברה', other: 'אחר', tax_withheld: 'מס במקור', hotel_share: 'חלק המלון', loan: 'הלוואה',
  purchase_installment: 'תשלום רכישה', deal_fee: 'דמי עסקה', commission: 'עמלה',
};

// The category as a client reads it. The manager's fee and the office's are two categories
// (decision 167, which replaced the Odessa-only "דמי ניהול STF" of decision 145).
export function categoryLabel(category: string, _city?: string | null): string {
  return CATEGORY_HE[category] ?? category;
}

// The client's own bank account shows what the reports say was paid into it, not
// the balance at the bank (we do not see what the owner takes out).
export const amountLabel = (kind: string) => (kind === 'client_bank' ? 'הופקד אצל הלקוח' : 'יתרה');

export function money(amount: number | null | undefined, currency: Currency | null | undefined): string {
  if (amount === null || amount === undefined) return '—';
  const n = new Intl.NumberFormat('he-IL', { maximumFractionDigits: 2 }).format(amount);
  return currency ? `${n} ${CURRENCY_SIGN[currency]}` : n;
}

export function date(d: string | null | undefined): string {
  return d ? dayjs(d).format('DD.MM.YYYY') : '—';
}

export const today = () => dayjs().format('YYYY-MM-DD');

export function isActiveLease(l: Lease, on = today()): boolean {
  return !!l.start_date && l.start_date <= on && (!l.end_date || l.end_date >= on);
}

export function isIncompleteLease(l: Lease): boolean {
  return !l.start_date || l.rent_amount === null || !l.rent_currency;
}

export function isCurrentOwnership(o: Ownership, on = today()): boolean {
  return o.valid_from <= on && (!o.valid_to || o.valid_to >= on);
}

export function currentLease(p: Property): Lease | undefined {
  return p.leases.filter((l) => isActiveLease(l)).sort((a, b) => (b.start_date ?? '').localeCompare(a.start_date ?? ''))[0];
}

// Names mix Latin, digits and Hebrew ("32-LOT1-BIG", "Balcescu 32-34"). Each one
// is wrapped in a Unicode isolate so the bidi algorithm keeps it in one piece.
const iso = (s: string) => `\u2068${s}\u2069`;

// Text pasted from a label above keeps those invisible marks; a name typed into a form must not
// ("Arcadia" + U+2069 became a second, look-alike building; decision 290).
export const plainText = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');

// Ukrainian buildings are numbered inside a project ("Lake city", building 2.4).
// The property's manager and project (decision 211).
export const currentManager = (p: { management_agreements?: { valid_to: string | null; manager: { id: string; display_name: string } | null }[] }) =>
  p.management_agreements?.find((m) => !m.valid_to)?.manager ?? null;
export const projectOf = (p: { building: { project?: { name: string; name_he?: string | null } | null } }) => p.building.project ? (p.building.project.name_he || p.building.project.name) : null;

// The Hebrew name when there is one (decision 335); the original stays for search and documents.
type Named = { name: string; name_he?: string | null };
export function buildingLabel(b: Named & { project?: Named | null }): string {
  if (!/^[\d.]+$/.test(b.name)) return iso(b.name_he || b.name);
  return b.project ? `${iso(b.project.name_he || b.project.name)} · בניין ${iso(b.name)}` : `בניין ${iso(b.name)}`;
}

export function propertyTitle(p: { unit_no: string; building: Named & { project?: Named | null } }): string {
  return `דירה ${iso(p.unit_no)} · ${buildingLabel(p.building)}`;
}

export function owners(p: Property): string {
  return p.ownerships.filter((o) => isCurrentOwnership(o)).map((o) => o.party.display_name).join(', ');
}

// Rooms of an apartment in Georgia (decision 249).
export const ROOMS_OPTIONS = [{ value: 'studio', label: 'סטודיו' }, { value: '1', label: '1' }, { value: '2', label: '2' }, { value: '3', label: '3' }];
export const roomsLabel = (r: string | null | undefined) => (r === 'studio' ? 'סטודיו' : r ?? null);

// The order of balances in "date + balances" (decision 257): first the money held by a manager
// (Gershon's, Ofir's… box), then the client's own; in each, hryvnia, lei, euro, dollar, shekel.
const CLIENT_SIDE = new Set(['client_bank', 'legacy_card', 'company']);
const CURRENCY_ORDER = ['UAH', 'RON', 'EUR', 'USD', 'ILS', 'GEL'];
export function balanceOrder(a: { kind: string; currency: string }, b: { kind: string; currency: string }): number {
  const side = (x: { kind: string }) => (CLIENT_SIDE.has(x.kind) ? 1 : 0);
  const cur = (x: { currency: string }) => { const i = CURRENCY_ORDER.indexOf(x.currency); return i < 0 ? 99 : i; };
  return side(a) - side(b) || cur(a) - cur(b);
}

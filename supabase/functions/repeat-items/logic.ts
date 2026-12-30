// The pure part of repeat-items (decision 328): which rows and past movements are compared, what
// the AI is shown, and which of its answers are kept. No I/O here, so it is tested with node --test.

// Categories that are never an item bought for the apartment: income, money moving, fees, taxes,
// bills. Everything else that is offered as an expense (repairs, "other", building expenses and
// the categories an admin added) is compared.
export const NOT_ITEMS = new Set([
  'rent', 'hotel_share', 'deposit', 'transfer', 'mgmt_fee', 'office_fee', 'utilities', 'legal_fees',
  'tax_withheld', 'vat', 'brokerage', 'commission', 'fx', 'opening_balance', 'loan',
  'purchase_installment', 'deal_fee', 'debt_repay',
]);
export const YEARS_BACK = 3;

export interface Category { code: string; expense: boolean }
export const itemCategories = (cats: Category[]) => new Set(cats.filter((c) => c.expense && !NOT_ITEMS.has(c.code)).map((c) => c.code));

export interface NewRow { id: string; property_id: string; occurred_on: string; description: string; amount: string }
export interface PastItem { transaction_id: string; property_id: string; occurred_on: string; description: string; amount: string }
export interface Match { row_id: string; transaction_id: string; item: string }

// The first day still compared: YEARS_BACK years before the earliest new row.
export function since(rows: { occurred_on: string }[], today: string): string {
  const first = rows.map((r) => r.occurred_on).filter(Boolean).sort()[0] ?? today;
  return `${Number(first.slice(0, 4)) - YEARS_BACK}${first.slice(4, 10)}`;
}

const clip = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

// One block per apartment: its new rows, then what was paid for it before.
export function prompt(rows: NewRow[], past: PastItem[]): string {
  const props = [...new Set(rows.map((r) => r.property_id))];
  return props.map((p, i) => {
    const mine = past.filter((x) => x.property_id === p && rows.some((r) => r.property_id === p && x.occurred_on <= r.occurred_on));
    return `<apartment n="${i + 1}">\n<new>\n${rows.filter((r) => r.property_id === p).map((r) => `[${r.id}] ${r.occurred_on} · ${r.amount} · ${clip(r.description, 300)}`).join('\n')}\n</new>\n<before>\n${
      mine.map((x) => `[${x.transaction_id}] ${x.occurred_on} · ${x.amount} · ${clip(x.description, 300)}`).join('\n') || '(nothing)'}\n</before>\n</apartment>`;
  }).join('\n\n');
}

export const SYSTEM = 'You check the expense report of a local manager of rented apartments abroad (Ukraine, Romania, Georgia, Greece) for an Israeli office. Managers sometimes ask again for money for an item that was already bought or replaced in the same apartment not long ago (a mattress, a boiler, a fridge, an air conditioner, a washing machine, a sofa, a mixer tap). For each apartment you get its new expense lines in <new> and what was paid for that apartment before in <before>, each with an id in brackets, a date, an amount and a free-text description in any language (Russian, Ukrainian, Romanian, Georgian, Greek, English, Hebrew). Find every new line that buys or replaces the same kind of physical item as an earlier line of the same apartment, in whatever language either is written: "матрас", "saltea", "מזרן" and "mattress" are the same item. Count only a concrete item or fixture that is bought, replaced or installed. Do not match general work (cleaning, a plumber call, painting, a repair with no item named, a service, a bill, a fee), and do not match two different items. A line that lists several items matches each earlier line that has one of them. item: the item in Hebrew, one or two words (e.g. "מזרן", "דוד מים"). Only ids that appear in the same apartment. When nothing matches, return an empty list.';

export const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['matches'],
  properties: {
    matches: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['row_id', 'transaction_id', 'item'],
      properties: { row_id: { type: 'string' }, transaction_id: { type: 'string' }, item: { type: 'string' } } } },
  },
};

// Keeps an answer only when the earlier movement belongs to the same apartment and came before.
export function keep(matches: Match[], rows: NewRow[], past: PastItem[]): Match[] {
  const row = new Map(rows.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const out: Match[] = [];
  for (const m of matches ?? []) {
    const r = row.get(m.row_id);
    const item = clip(String(m.item ?? ''), 80);
    if (!r || !item || seen.has(`${m.row_id}|${m.transaction_id}`)) continue;
    if (!past.some((x) => x.transaction_id === m.transaction_id && x.property_id === r.property_id && x.occurred_on <= r.occurred_on)) continue;
    seen.add(`${m.row_id}|${m.transaction_id}`);
    out.push({ row_id: m.row_id, transaction_id: m.transaction_id, item });
  }
  return out;
}

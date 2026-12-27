import type { EntryRow } from './queries';

// The ledger as the client sees it (SPEC decision 303), for printing from a client's or a
// property's card, as in the client's statement (decisions 208, 255): the manager's fee and the
// office's are one line, "דמי ניהול", per account, month and apartment (decision 306: they are
// posted on different days, the office's on the 1st and the manager's at the month's end), dated
// on the last of them, with no description; and
// on a property's card only the owners' own accounts (not the office's share held by a manager,
// decision 146). Nothing changes in the ledger itself: this is only what is shown and exported.
export const FEE_CATEGORIES = new Set(['mgmt_fee', 'office_fee']);
export const MERGED_FEE = 'fee';   // the category of a merged line; its label is in CATEGORY_HE

const r2 = (n: number) => Math.round(n * 100) / 100;

// `from`: the start of the range shown (decision 307); a month it cuts is merged on each side apart,
// so no fee moves from before the range into it.
export function censorEntries(entries: EntryRow[], keepAccount: (accountId: string) => boolean = () => true, from?: string): EntryRow[] {
  const out: EntryRow[] = [];
  const at = new Map<string, EntryRow>();
  for (const e of entries) {
    if (!keepAccount(e.account_id ?? '')) continue;
    if (!FEE_CATEGORIES.has(e.transaction.category)) { out.push(e); continue; }
    const key = `${e.account_id}|${e.transaction.occurred_on.slice(0, 7)}${from && e.transaction.occurred_on < from ? '<' : ''}|${e.property?.id ?? ''}`;
    const was = at.get(key);
    if (was) {
      was.amount = r2(Number(was.amount) + Number(e.amount));
      if (e.transaction.occurred_on > was.transaction.occurred_on) was.transaction.occurred_on = e.transaction.occurred_on;
      continue;
    }
    const line: EntryRow = {
      ...e, id: `fee:${key}`, amount: Number(e.amount), memo: null,
      transaction: { ...e.transaction, id: `fee:${key}`, category: MERGED_FEE, description: null, import_batch_id: null, source: null },
    };
    at.set(key, line);
    out.push(line);
  }
  // A merged line may now be later than the lines after it: back in date order (a stable sort).
  return out.sort((a, b) => a.transaction.occurred_on.localeCompare(b.transaction.occurred_on));
}

// A merged line stands for several movements: it can't be edited, voided or moved.
export const isMerged = (e: EntryRow) => e.id.startsWith('fee:');

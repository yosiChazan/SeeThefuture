// A client's statement for a period (SPEC decision 208), per account (who holds the money, in what
// currency): the balance before the period, then either one line per month (income, expenses,
// net) or every entry with the balance after it, and the balance at the end. Amounts are never
// converted: each account stays in its own currency. Pure, tested.

export interface StatementAccount { id: string; title: string; currency: string }
export interface StatementEntry { account_id: string; amount: number; on: string; label: string; place: string | null }
export interface MonthLine { month: string; income: number; expenses: number; net: number; balance: number }
export interface DetailLine { on: string; label: string; place: string | null; amount: number; balance: number }
export interface AccountStatement {
  account: StatementAccount; opening: number; closing: number; income: number; expenses: number;
  months: MonthLine[]; lines: DetailLine[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function buildStatement(accounts: StatementAccount[], entries: StatementEntry[], from: string, to: string): AccountStatement[] {
  return accounts.map((account) => {
    const mine = entries.filter((e) => e.account_id === account.id).sort((a, b) => a.on.localeCompare(b.on));
    const opening = r2(mine.filter((e) => e.on < from).reduce((a, e) => a + e.amount, 0));
    const inPeriod = mine.filter((e) => e.on >= from && e.on <= to);
    let balance = opening;
    const lines = inPeriod.map((e) => { balance = r2(balance + e.amount); return { on: e.on, label: e.label, place: e.place, amount: e.amount, balance }; });
    const byMonth = new Map<string, { income: number; expenses: number }>();
    for (const e of inPeriod) {
      const m = byMonth.get(e.on.slice(0, 7)) ?? byMonth.set(e.on.slice(0, 7), { income: 0, expenses: 0 }).get(e.on.slice(0, 7))!;
      if (e.amount >= 0) m.income += e.amount; else m.expenses += e.amount;
    }
    let running = opening;
    const months = [...byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([month, m]) => {
      running = r2(running + m.income + m.expenses);
      return { month, income: r2(m.income), expenses: r2(m.expenses), net: r2(m.income + m.expenses), balance: running };
    });
    const income = r2(inPeriod.filter((e) => e.amount >= 0).reduce((a, e) => a + e.amount, 0));
    const expenses = r2(inPeriod.filter((e) => e.amount < 0).reduce((a, e) => a + e.amount, 0));
    return { account, opening, closing: r2(opening + income + expenses), income, expenses, months, lines };
  }).filter((s) => s.opening !== 0 || s.lines.length > 0);
}

// The manager's fee and the company's fee are one "דמי ניהול" line for the client (decision 255):
// fee lines of the same account, month and apartment are added up into one, dated on the last of
// them (decision 306: the office's fee is posted on the 1st, the manager's at the month's end).
// With a period, a month cut by its start or end is merged on each side apart, so no fee moves
// into or out of the period.
export function mergeFees<T extends StatementEntry & { fee?: boolean }>(entries: T[], from?: string, to?: string): StatementEntry[] {
  const out: StatementEntry[] = [];
  const at = new Map<string, StatementEntry>();
  for (const e of entries) {
    const { fee, ...line } = e;
    if (!fee) { out.push(line); continue; }
    const side = from && e.on < from ? '<' : to && e.on > to ? '>' : '';
    const k = `${e.account_id}|${e.on.slice(0, 7)}${side}|${e.place ?? ''}`;
    const was = at.get(k);
    if (was) { was.amount = r2(was.amount + e.amount); if (e.on > was.on) was.on = e.on; }
    else { const n = { ...line }; at.set(k, n); out.push(n); }
  }
  return out.sort((a, b) => a.on.localeCompare(b.on));
}

// All the accounts in one list by date, with every account's balance after each line (decision
// 256), as "תאריך + יתרות" in the office's ledger: the line's own account's balance moves, the
// others stay. From the per-account statements, so the numbers are the same.
export interface CombinedLine { on: string; label: string; place: string | null; account: number; amount: number; balances: number[] }
export function combine(statements: AccountStatement[]): { opening: number[]; closing: number[]; lines: CombinedLine[] } {
  const bal = statements.map((s) => s.opening);
  const all = statements.flatMap((s, account) => s.lines.map((l, i) => ({ ...l, account, i })))
    .sort((a, b) => a.on.localeCompare(b.on) || a.account - b.account || a.i - b.i);
  const lines = all.map((l) => { bal[l.account] = l.balance; return { on: l.on, label: l.label, place: l.place, account: l.account, amount: l.amount, balances: [...bal] }; });
  return { opening: statements.map((s) => s.opening), closing: statements.map((s) => s.closing), lines };
}

import type { StatementLine } from './libra.ts';

// Matching a bank statement's credits to the transfers to an owner that a manager reported
// (SPEC decision 293). A credit verifies a transfer of exactly the same amount and currency.
// Same day: verified as it is. Another day: the office is asked whether the bank's date can
// be the transfer's (Itai's reports have transfers with no date or a wrong one). When several
// transfers have the amount, the one closest in date is proposed; every transfer and every
// credit is used once, the closest pairs first.

export interface Transfer {
  id: string;            // the transaction
  date: string;          // YYYY-MM-DD as posted
  amount: number;        // what reached the owner's account, positive
  description: string | null;
  bankRef: string | null;  // set when a statement already verified it
  verified: boolean;     // verified in any way (a statement, or confirmed by hand)
}

export interface Match { line: StatementLine; transfer: Transfer; days: number }

export interface Reconciliation {
  exact: Match[];        // same amount, same day: verified
  ask: Match[];          // same amount, another day: "can this be the date?"
  already: StatementLine[];       // credits that already verified a transfer (same bank reference)
  bankOnly: StatementLine[];      // credits with no reported transfer of that amount
  systemOnly: Transfer[];         // unverified transfers dated in the statement's period with no credit
}

const cents = (n: number) => Math.round(n * 100);
const dayNo = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
export const daysBetween = (a: string, b: string) => Math.abs(dayNo(a) - dayNo(b));

export function reconcile(lines: StatementLine[], transfers: Transfer[], period: { from: string; to: string }): Reconciliation {
  const usedRefs = new Set(transfers.map((t) => t.bankRef).filter(Boolean));
  const credits = lines.filter((l) => l.amount > 0);
  const already = credits.filter((l) => l.ref && usedRefs.has(l.ref));
  const open = credits.filter((l) => !already.includes(l));
  const candidates = transfers.filter((t) => !t.verified);

  const pairs: Match[] = [];
  for (const line of open) {
    for (const t of candidates) {
      if (cents(t.amount) === cents(line.amount)) pairs.push({ line, transfer: t, days: daysBetween(line.date, t.date) });
    }
  }
  // Closest first; on a tie the earlier transfer, so the order is stable.
  pairs.sort((a, b) => a.days - b.days || a.transfer.date.localeCompare(b.transfer.date) || a.line.date.localeCompare(b.line.date));
  const takenLines = new Set<StatementLine>();
  const takenTransfers = new Set<string>();
  const exact: Match[] = []; const ask: Match[] = [];
  for (const p of pairs) {
    if (takenLines.has(p.line) || takenTransfers.has(p.transfer.id)) continue;
    takenLines.add(p.line); takenTransfers.add(p.transfer.id);
    (p.days === 0 ? exact : ask).push(p);
  }
  const byDate = (a: Match, b: Match) => a.line.date.localeCompare(b.line.date);
  return {
    exact: exact.sort(byDate),
    ask: ask.sort(byDate),
    already,
    bankOnly: open.filter((l) => !takenLines.has(l)),
    systemOnly: candidates.filter((t) => !takenTransfers.has(t.id) && t.date >= period.from && t.date <= period.to)
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}

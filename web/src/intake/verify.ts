import type { StatementLine } from './libra.ts';

// Matching a bank statement's credits to the transfers to an owner that a manager reported
// (SPEC decision 293). A credit verifies a transfer of exactly the same amount and currency.
// Same day: verified as it is. Another day: the office is asked whether the bank's date can
// be the transfer's (Itai's reports have transfers with no date or a wrong one). When several
// transfers have the amount, the one closest in date is proposed; every transfer and every
// credit is used once, the closest pairs first. What is left is the answer to "did every
// declared transfer arrive?": a manager's credit near a transfer of another amount, transfers
// missing from the bank, and the manager's credits nobody declared.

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
  amountDiff: Match[];   // a manager's credit near a reported transfer, of another amount: shown, never verified
  already: StatementLine[];       // credits that already verified a transfer (same bank reference)
  bankOnly: StatementLine[];      // the manager's credits with no reported transfer: arrived without being declared
  others: StatementLine[];        // credits from anyone else (a tenant, the owner): not the manager's transfers
  systemOnly: Transfer[];         // unverified transfers dated in the statement's period with no credit: missing
  summary: Summary;
}

// The answer to "did every transfer the manager declared for this period arrive?"
export interface Summary {
  declared: number;      // transfers dated in the statement's period (verified before or not)
  verifiedBefore: number;// of those, verified already (by a statement or by hand)
  arrived: number;       // found the same day
  otherDate: number;     // found with the same amount on another day (to confirm)
  amountDiff: number;    // a credit near the date, of another amount
  missing: number;       // nothing in the bank
  undeclared: number;    // the manager's credits with no declared transfer
  complete: boolean;     // every declared transfer in the period is verified or found the same day
}

// Itai's company, the payer on his transfers to owners (decision 293). Credits from anyone
// else are listed apart and never count as an undeclared transfer.
export const ITAI_PAYER = /EDEN\s+INVESTMENTS|LIAD/i;

// How far apart a credit and a transfer of different amounts may be and still be shown together.
export const AMOUNT_DIFF_DAYS = 10;

const cents = (n: number) => Math.round(n * 100);
const dayNo = (d: string) => Math.round(Date.parse(`${d}T00:00:00Z`) / 86_400_000);
export const daysBetween = (a: string, b: string) => Math.abs(dayNo(a) - dayNo(b));

export function reconcile(lines: StatementLine[], transfers: Transfer[], period: { from: string; to: string }, isManager: (l: StatementLine) => boolean = (l) => ITAI_PAYER.test(l.payer ?? l.description)): Reconciliation {
  const usedRefs = new Set(transfers.map((t) => t.bankRef).filter(Boolean));
  // A currency exchange between the owner's own accounts is not a transfer to them.
  const credits = lines.filter((l) => l.amount > 0 && !l.internal);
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
  const inPeriod = (t: Transfer) => t.date >= period.from && t.date <= period.to;

  // What is left: the manager's credits and the unverified transfers of the period, of
  // different amounts. Close in date, they are most likely the same transfer with another sum.
  const leftLines = open.filter((l) => !takenLines.has(l) && isManager(l));
  const leftTransfers = candidates.filter((t) => !takenTransfers.has(t.id) && inPeriod(t));
  const near: Match[] = [];
  for (const line of leftLines) for (const t of leftTransfers) {
    const days = daysBetween(line.date, t.date);
    if (days <= AMOUNT_DIFF_DAYS) near.push({ line, transfer: t, days });
  }
  near.sort((a, b) => a.days - b.days || Math.abs(a.line.amount - a.transfer.amount) - Math.abs(b.line.amount - b.transfer.amount));
  const amountDiff: Match[] = [];
  for (const p of near) {
    if (takenLines.has(p.line) || takenTransfers.has(p.transfer.id)) continue;
    takenLines.add(p.line); takenTransfers.add(p.transfer.id);
    amountDiff.push(p);
  }

  const unmatched = open.filter((l) => !takenLines.has(l));
  const bankOnly = unmatched.filter(isManager);
  const systemOnly = candidates.filter((t) => !takenTransfers.has(t.id) && inPeriod(t)).sort((a, b) => a.date.localeCompare(b.date));
  const declared = transfers.filter(inPeriod);
  const verifiedBefore = declared.filter((t) => t.verified).length;
  const exactInPeriod = exact.filter((m) => inPeriod(m.transfer)).length;
  return {
    exact: exact.sort(byDate),
    ask: ask.sort(byDate),
    amountDiff: amountDiff.sort(byDate),
    already,
    bankOnly,
    others: unmatched.filter((l) => !isManager(l)),
    systemOnly,
    summary: {
      declared: declared.length, verifiedBefore, arrived: exact.length, otherDate: ask.length, amountDiff: amountDiff.length,
      missing: systemOnly.length, undeclared: bankOnly.length,
      complete: verifiedBefore + exactInPeriod === declared.length,
    },
  };
}

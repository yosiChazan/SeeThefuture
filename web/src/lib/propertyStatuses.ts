// Property statuses (SPEC decision 276): a list the office manages in Settings
// (app.property_statuses). The labels, colours and order live here, filled in place when the
// list loads, so every screen reads them synchronously. The defaults are the list as the
// migration seeds it, for tests and the first paint.
export interface PropertyStatusRow { code: string; label: string; color: string; position: number; inactive: boolean; builtin: boolean }

export const STATUS_COLORS = ['gray', 'dark', 'red', 'pink', 'grape', 'violet', 'indigo', 'blue', 'cyan', 'teal', 'green', 'lime', 'yellow', 'orange'] as const;

export const DEFAULT_STATUSES: PropertyStatusRow[] = [
  { code: 'under_construction', label: 'בבנייה', color: 'orange', position: 10, inactive: false, builtin: true },
  { code: 'renovation', label: 'בתהליך שיפוץ וחיזוק', color: 'yellow', position: 20, inactive: false, builtin: true },
  { code: 'vacant', label: 'פנוי', color: 'gray', position: 30, inactive: false, builtin: true },
  { code: 'rented', label: 'מושכר', color: 'teal', position: 40, inactive: false, builtin: true },
  { code: 'short_term', label: 'השכרה קצרה', color: 'blue', position: 50, inactive: false, builtin: true },
  { code: 'owner_use', label: 'בשימוש הבעלים', color: 'grape', position: 60, inactive: false, builtin: true },
  { code: 'sold', label: 'נמכר', color: 'dark', position: 70, inactive: true, builtin: true },
  { code: 'cancelled', label: 'בוטל לפני התקשרות', color: 'red', position: 80, inactive: true, builtin: false },
];

export const STATUS_HE: Record<string, string> = {};
export const STATUS_COLOR: Record<string, string> = {};
const INACTIVE = new Set<string>();

// Replaces the list in place, in its order (object keys keep insertion order).
export function applyStatuses(rows: PropertyStatusRow[]) {
  for (const k of Object.keys(STATUS_HE)) delete STATUS_HE[k];
  for (const k of Object.keys(STATUS_COLOR)) delete STATUS_COLOR[k];
  INACTIVE.clear();
  for (const r of [...rows].sort((a, b) => a.position - b.position || a.label.localeCompare(b.label))) {
    STATUS_HE[r.code] = r.label;
    STATUS_COLOR[r.code] = r.color;
    if (r.inactive) INACTIVE.add(r.code);
  }
}
applyStatuses(DEFAULT_STATUSES);

// Outside the active portfolio (sold, cancelled before engagement, ...): left out of the
// statistics and the completeness checks; a client with only these is a former client.
export const isInactiveStatus = (status: string | null | undefined) => !!status && INACTIVE.has(status);
export const statusLabel = (status: string) => STATUS_HE[status] ?? status;
export const statusOptions = () => Object.entries(STATUS_HE).map(([value, label]) => ({ value, label }));

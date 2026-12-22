// Income and expense categories (SPEC decision 301). The list lives in app.txn_categories:
// the built-in ones, which the reports and the system rely on, and those an admin adds in
// Settings. The names are kept in CATEGORY_HE too, so every screen that shows a movement's
// category shows the name from Settings; custom income categories count as income in the
// statistics.
import { useQuery } from '@tanstack/react-query';
import { CATEGORY_HE } from './format';
import { setCustomIncome } from './stats';
import { must, supabase } from './supabase';

export interface TxnCategory { code: string; label: string; income: boolean; expense: boolean; builtin: boolean; position: number }

export function useTxnCategories() {
  return useQuery({
    queryKey: ['txn_categories'],
    staleTime: 5 * 60_000,
    retry: false,   // before migration 124 the list is missing; the built-in names stay
    queryFn: async () => {
      const list = must(await supabase.from('txn_categories').select('code, label, income, expense, builtin, position')
        .order('position').order('label')) as TxnCategory[];
      for (const c of list) CATEGORY_HE[c.code] = c.label;
      setCustomIncome(list.filter((c) => !c.builtin && c.income && !c.expense).map((c) => c.code));
      return list;
    },
  });
}

// The choices of the "type" field when a movement is entered by hand, in the order of Settings.
// Before the list loads (or if it fails), the built-in ones.
export function categoryOptions(list: TxnCategory[] | undefined, dir: 'in' | 'out', fallback: string[]) {
  const codes = list ? list.filter((c) => (dir === 'in' ? c.income : c.expense)).map((c) => c.code) : fallback;
  return codes.map((c) => ({ value: c, label: c === 'transfer' ? 'העברה ללקוח' : CATEGORY_HE[c] ?? c }));
}

import { useQuery } from '@tanstack/react-query';
import { applyStatuses, type PropertyStatusRow } from './propertyStatuses';
import { must, supabase } from './supabase';

// Loads the office's list of property statuses (decision 276) into the shared maps.
export function usePropertyStatuses() {
  return useQuery({
    queryKey: ['property_statuses'],
    queryFn: async () => {
      const rows = must(await supabase.from('property_statuses').select('code, label, color, position, inactive, builtin').order('position')) as PropertyStatusRow[];
      applyStatuses(rows);
      return rows;
    },
    staleTime: 5 * 60_000,
  });
}

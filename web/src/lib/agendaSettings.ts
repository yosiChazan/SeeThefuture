// The person's own day-plan settings (decision 323), kept with their login (user metadata), so they
// follow them to every device and need no table.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_PLAN, type PlanSettings } from './agenda';
import { supabase } from './supabase';

const KEY = ['agenda-settings'];

export function usePlanSettings() {
  return useQuery({
    queryKey: KEY, staleTime: 5 * 60_000,
    queryFn: async (): Promise<PlanSettings> => {
      const { data } = await supabase.auth.getUser();
      const s = (data.user?.user_metadata?.agenda_plan ?? {}) as Partial<PlanSettings>;
      return { ...DEFAULT_PLAN, ...s };
    },
  });
}

export function useSavePlanSettings() {
  const qc = useQueryClient();
  return async (s: PlanSettings) => {
    const { error } = await supabase.auth.updateUser({ data: { agenda_plan: s } });
    if (error) throw error;
    qc.setQueryData(KEY, s);
  };
}

import { useQuery } from '@tanstack/react-query';
import { buildGroups, type FileCategory } from './fileGroups';
import { must, supabase } from './supabase';

// The file groups with the categories added in Settings (SPEC decision 107), apart for
// properties and for clients (decision 268).
export function useFileCategories(appliesTo: 'property' | 'party' = 'property') {
  return useQuery({
    queryKey: ['file-categories', appliesTo],
    queryFn: async () => must(await supabase.from('file_categories').select('id, label, sensitive, position').eq('applies_to', appliesTo).order('position')) as FileCategory[],
    staleTime: 5 * 60 * 1000,
  });
}
export function useFileGroups() {
  const q = useFileCategories('property');
  return buildGroups(q.data ?? []);
}

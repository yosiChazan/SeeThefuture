import { Anchor, type AnchorProps } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { must, supabase } from '../lib/supabase';

// A link to an apartment. "Alliance special" apartments (decision 197) are linked in red, with a
// tooltip, wherever the office sees them (decision 276). One cached list of their ids serves every link;
// switching the mark on the property card refreshes it (same 'special-alliance' key prefix).
export function useSpecialAllianceIds() {
  return useQuery({
    queryKey: ['special-alliance', 'property-ids'],
    queryFn: async () => new Set((must(await supabase.from('properties').select('id').eq('special_alliance', true)) as { id: string }[]).map((r) => r.id)),
    staleTime: 5 * 60_000,
  });
}

export function PropertyAnchor({ id, children, target, ...rest }: AnchorProps & { id: string; children: ReactNode; target?: string }) {
  const special = useSpecialAllianceIds().data?.has(id) ?? false;
  return (
    <Anchor component={Link} to={`/properties/${id}`} target={target} {...rest}
      {...(special ? { c: 'red.7', fw: 700, title: 'אליאנס מיוחד' } : {})}>{children}</Anchor>
  );
}

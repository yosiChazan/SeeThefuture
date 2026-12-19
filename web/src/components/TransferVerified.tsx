import { Badge, Tooltip } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { date } from '../lib/format';
import { must, supabase } from '../lib/supabase';

// Whether a transfer to an owner was verified (decisions 209, 293): against the owner's bank
// statement, or confirmed by hand. Every transfer without a row is unverified.

export interface Verification { transaction_id: string; method: 'manual' | 'bank_statement'; bank_date: string | null; bank_ref: string | null; note: string | null; confirmed_at: string }

export function useVerifications(ids: string[]) {
  const key = [...new Set(ids)].sort();
  return useQuery({
    queryKey: ['transfer-verifications', key], enabled: key.length > 0,
    queryFn: async () => {
      const out = new Map<string, Verification>();
      for (let i = 0; i < key.length; i += 300) {
        const rows = must(await supabase.from('transfer_confirmations').select('transaction_id, method, bank_date, bank_ref, note, confirmed_at').in('transaction_id', key.slice(i, i + 300))) as Verification[];
        for (const r of rows) out.set(r.transaction_id, r);
      }
      return out;
    },
  });
}

export function VerifiedBadge({ v }: { v: Verification | undefined }) {
  if (!v) return <Tooltip label="אין עדיין אישור שההעברה הגיעה לבעלים (דף בנק או אישור ידני)"><Badge size="xs" variant="outline" color="gray">לא אומת</Badge></Tooltip>;
  if (v.method === 'bank_statement') {
    return (
      <Tooltip label={`נמצא בדף החשבון: ${date(v.bank_date)}${v.bank_ref ? ` · ${v.bank_ref}` : ''}${v.note ? ` · ${v.note}` : ''}`}>
        <Badge size="xs" variant="light" color="teal">אומת בבנק</Badge>
      </Tooltip>
    );
  }
  return <Tooltip label={`סומן ידנית ב-${date(v.confirmed_at.slice(0, 10))}${v.note ? `: ${v.note}` : ''}`}><Badge size="xs" variant="light" color="blue">אושר ידנית</Badge></Tooltip>;
}

import { Badge, Group, Paper, SegmentedControl, Table, Text, TextInput, Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useMemo, useState } from 'react';
import { COUNTRY_HE } from '../lib/format';
import { must, supabase } from '../lib/supabase';
import type { Country } from '../lib/types';
import { ExportButtons } from './ExportButtons';

// The files of a country's ZIPs that did not go up (decision 245): each with its whole path, why,
// and from which ZIP. Left out on purpose (bank details, passwords, cards, system files), failed,
// or already in the country. A file uploaded later drops out of the list.
type Reason = 'blocked' | 'failed' | 'same';
interface Skip { id: string; path: string; reason: Reason; detail: string | null; zip_name: string | null; created_at: string }
const REASON: Record<Reason, { label: string; color: string }> = {
  blocked: { label: 'לא הועלה בכוונה', color: 'orange' },
  failed: { label: 'נכשל', color: 'red' },
  same: { label: 'כבר היה במערכת', color: 'gray' },
};

export function useUploadSkips(country: Country | null) {
  return useQuery({
    queryKey: ['doc-upload-skips', country], enabled: !!country,
    queryFn: async () => {
      const out: Skip[] = [];
      for (let from = 0; ; from += 1000) {
        const page = must(await supabase.from('doc_upload_skips').select('id, path, reason, detail, zip_name, created_at')
          .eq('country_code', country!).is('resolved_at', null).order('path').range(from, from + 999)) as Skip[];
        out.push(...page);
        if (page.length < 1000) return out;
      }
    },
  });
}

export function UploadSkips({ country }: { country: Country }) {
  const q = useUploadSkips(country);
  const [show, setShow] = useState<'missing' | Reason>('missing');
  const [search, setSearch] = useState('');
  const rows = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return (q.data ?? []).filter((s) => (show === 'missing' ? s.reason !== 'same' : s.reason === show))
      .filter((s) => words.every((w) => `${s.path} ${s.detail ?? ''} ${s.zip_name ?? ''}`.toLowerCase().includes(w)));
  }, [q.data, show, search]);
  const count = (r: Reason) => (q.data ?? []).filter((s) => s.reason === r).length;
  return (
    <Paper withBorder p="sm">
      <Group justify="space-between" mb="xs" wrap="wrap">
        <Title order={4}>קבצים שלא עלו · {COUNTRY_HE[country]}</Title>
        <ExportButtons title={`קבצים שלא עלו ${COUNTRY_HE[country]}`} subtitle={show === 'missing' ? 'לא הועלו בכוונה ונכשלו' : REASON[show].label}
          headers={['נתיב', 'סיבה', 'פרטים', 'ZIP', 'מתי']} rows={() => rows.map((s) => [s.path, REASON[s.reason].label, s.detail ?? '', s.zip_name ?? '', dayjs(s.created_at).format('DD.MM.YYYY')])} />
      </Group>
      <Group gap="sm" mb="xs" wrap="wrap">
        <SegmentedControl size="xs" value={show} onChange={(v) => setShow(v as typeof show)} data={[
          { value: 'missing', label: `לא במערכת (${count('blocked') + count('failed')})` },
          { value: 'blocked', label: `בכוונה (${count('blocked')})` },
          { value: 'failed', label: `נכשלו (${count('failed')})` },
          { value: 'same', label: `כבר היו (${count('same')})` },
        ]} />
        <TextInput size="xs" placeholder="חיפוש בנתיב" value={search} onChange={(e) => setSearch(e.currentTarget.value)} w={240} />
        <Text size="xs" c="dimmed">{rows.length} קבצים</Text>
      </Group>
      {q.isLoading ? <Text size="sm" c="dimmed">טוען…</Text> : !rows.length ? <Text size="sm" c="dimmed">אין</Text> : (
        <Table.ScrollContainer minWidth={700} mah="60vh">
          <Table fz="sm" striped verticalSpacing={4} stickyHeader>
            <Table.Thead><Table.Tr><Table.Th>נתיב מלא</Table.Th><Table.Th w={130}>סיבה</Table.Th><Table.Th>פרטים</Table.Th><Table.Th w={150}>ZIP</Table.Th><Table.Th w={90}>מתי</Table.Th></Table.Tr></Table.Thead>
            <Table.Tbody>{rows.map((s) => (
              <Table.Tr key={s.id}>
                <Table.Td><Text size="xs" dir="auto" style={{ overflowWrap: 'anywhere' }}>{s.path}</Text></Table.Td>
                <Table.Td><Badge size="xs" variant="light" color={REASON[s.reason].color}>{REASON[s.reason].label}</Badge></Table.Td>
                <Table.Td><Text size="xs" c="dimmed">{s.detail ?? ''}</Text></Table.Td>
                <Table.Td><Text size="xs" c="dimmed" dir="auto">{s.zip_name ?? ''}</Text></Table.Td>
                <Table.Td><Text size="xs">{dayjs(s.created_at).format('DD.MM.YYYY')}</Text></Table.Td>
              </Table.Tr>
            ))}</Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      )}
    </Paper>
  );
}

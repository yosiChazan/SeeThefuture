import { NumberInput, SegmentedControl, SimpleGrid, Stack, Text, Textarea } from '@mantine/core';

// Year built and renovation (decision 281): empty when not known. The description is only
// for a renovated apartment, so "no" or "unknown" clears it on save.
export interface AgeValue { year_built: number | ''; renovated: boolean | null; renovation_notes: string }

export const ageFrom = (p: { year_built?: number | null; renovated?: boolean | null; renovation_notes?: string | null }): AgeValue =>
  ({ year_built: p.year_built ?? '', renovated: p.renovated ?? null, renovation_notes: p.renovation_notes ?? '' });

export const ageRow = (a: AgeValue) => ({
  year_built: a.year_built === '' ? null : a.year_built,
  renovated: a.renovated,
  renovation_notes: a.renovated ? a.renovation_notes.trim() || null : null,
});

const thisYear = new Date().getFullYear();
export const ageValid = (a: AgeValue) => a.year_built === '' || (a.year_built >= 1800 && a.year_built <= thisYear + 5);

const RENOVATED = [{ value: 'yes', label: 'כן' }, { value: 'no', label: 'לא' }, { value: 'unknown', label: 'לא ידוע' }];

export function PropertyAgeFields({ value: a, onChange }: { value: AgeValue; onChange: (a: AgeValue) => void }) {
  return (
    <Stack gap="xs">
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <NumberInput label="שנת בנייה" placeholder="לא ידוע" min={1800} max={thisYear + 5} allowDecimal={false} allowNegative={false} thousandSeparator=""
          value={a.year_built} error={ageValid(a) ? undefined : `שנה בין 1800 ל-${thisYear + 5}`}
          onChange={(x) => onChange({ ...a, year_built: x === '' ? '' : Number(x) })} />
        <div>
          <Text size="sm" fw={500} mb={4}>עבר שיפוץ?</Text>
          <SegmentedControl fullWidth data={RENOVATED} value={a.renovated === null ? 'unknown' : a.renovated ? 'yes' : 'no'}
            onChange={(x) => onChange({ ...a, renovated: x === 'unknown' ? null : x === 'yes' })} />
        </div>
      </SimpleGrid>
      {a.renovated && (
        <Textarea label="תיאור השיפוץ" placeholder="מה שופץ, מתי, על ידי מי, בכמה" autosize minRows={2} maxRows={8}
          value={a.renovation_notes} onChange={(e) => onChange({ ...a, renovation_notes: e.currentTarget.value })} />
      )}
    </Stack>
  );
}

export const renovatedLabel = (r: boolean | null | undefined) => (r === true ? 'כן' : r === false ? 'לא' : null);

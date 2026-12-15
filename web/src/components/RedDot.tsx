import { Badge, SegmentedControl, Text } from '@mantine/core';

// Red dot ("bulina roșie", decision 286): Romania only. true = red dot (seismic class RsI,
// or old U1), false = checked and not red, null = not known.
const OPTIONS = [{ value: 'yes', label: 'כן' }, { value: 'no', label: 'לא' }, { value: 'unknown', label: 'לא ידוע' }];

export function RedDotField({ value, onChange }: { value: boolean | null; onChange: (v: boolean | null) => void }) {
  return (
    <div>
      <Text size="sm" fw={500} mb={4}>נקודה אדומה (בולינה רושיה)</Text>
      <SegmentedControl fullWidth data={OPTIONS} value={value === null ? 'unknown' : value ? 'yes' : 'no'}
        onChange={(x) => onChange(x === 'unknown' ? null : x === 'yes')} />
    </div>
  );
}

export const redDotLabel = (r: boolean | null | undefined) => (r === true ? 'כן' : r === false ? 'לא' : null);

export const RedDotBadge = ({ red }: { red?: boolean | null }) =>
  red ? <Badge color="red" variant="filled" leftSection="●">נקודה אדומה</Badge> : null;

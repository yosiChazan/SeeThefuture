import { Alert, Group, Loader, SegmentedControl, Table, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

// An Excel or CSV file shown here, in the browser (decision 269): Google's viewer does not open
// the files of our private storage reliably. Every sheet, up to 500 rows and 40 columns each.
// The old binary .xls cannot be read here; it is downloaded instead.
export const isSheet = (name: string) => /\.(xlsx|xlsm|csv)$/i.test(name);
type Sheet = { name: string; rows: string[][]; more: boolean };
const MAX_ROWS = 500, MAX_COLS = 40;

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toLocaleDateString('he-IL');
  if (typeof v === 'object') {
    const o = v as { result?: unknown; text?: string; richText?: { text: string }[]; hyperlink?: string; error?: string };
    if (o.result !== undefined) return cellText(o.result);
    if (o.richText) return o.richText.map((r) => r.text).join('');
    if (o.text !== undefined) return String(o.text);
    if (o.error) return o.error;
    return '';
  }
  return typeof v === 'number' ? v.toLocaleString('he-IL', { maximumFractionDigits: 4 }) : String(v);
}

async function read(url: string, name: string): Promise<Sheet[]> {
  const buf = await (await fetch(url)).arrayBuffer();
  if (/\.csv$/i.test(name)) {
    const lines = new TextDecoder().decode(buf).split(/\r?\n/).filter((l) => l.length);
    const rows = lines.slice(0, MAX_ROWS).map((l) => l.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).slice(0, MAX_COLS).map((c) => c.replace(/^"|"$/g, '').replace(/""/g, '"')));
    return [{ name: 'CSV', rows, more: lines.length > MAX_ROWS }];
  }
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  return wb.worksheets.map((ws) => {
    const rows: string[][] = [];
    const cols = Math.min(ws.actualColumnCount || ws.columnCount, MAX_COLS);
    ws.eachRow({ includeEmpty: true }, (row, i) => {
      if (i > MAX_ROWS) return;
      rows.push(Array.from({ length: cols }, (_, c) => cellText(row.getCell(c + 1).value)));
    });
    return { name: ws.name, rows, more: ws.rowCount > MAX_ROWS };
  });
}

export function SheetPreview({ url, name, height = '70vh' }: { url: string; name: string; height?: string }) {
  const q = useQuery({ queryKey: ['sheet-preview', url], queryFn: () => read(url, name), staleTime: Infinity, retry: false });
  const [tab, setTab] = useState(0);
  if (q.isLoading) return <Group justify="center" p="xl"><Loader size="sm" /><Text size="sm" c="dimmed">קורא את הקובץ…</Text></Group>;
  if (q.error) return <Alert color="orange">לא הצלחתי לקרוא את הקובץ כאן ({(q.error as Error).message}). אפשר לפתוח אותו בלשונית חדשה.</Alert>;
  const sheets = q.data ?? [];
  const s = sheets[Math.min(tab, sheets.length - 1)];
  if (!s) return <Text size="sm" c="dimmed">הקובץ ריק.</Text>;
  return (
    <div>
      {sheets.length > 1 && <SegmentedControl size="xs" mb="xs" value={String(tab)} onChange={(v) => setTab(Number(v))} data={sheets.map((x, i) => ({ value: String(i), label: x.name }))} />}
      <div style={{ maxHeight: height, overflow: 'auto', border: '1px solid var(--mantine-color-gray-3)', borderRadius: 4 }}>
        <Table fz="xs" withColumnBorders striped verticalSpacing={2} style={{ whiteSpace: 'nowrap' }}>
          <Table.Tbody>{s.rows.map((r, i) => (
            <Table.Tr key={i}><Table.Td c="dimmed" bg="gray.0">{i + 1}</Table.Td>{r.map((c, j) => <Table.Td key={j} dir="auto">{c}</Table.Td>)}</Table.Tr>
          ))}</Table.Tbody>
        </Table>
      </div>
      {s.more && <Text size="xs" c="dimmed" mt={4}>מוצגות {MAX_ROWS} השורות הראשונות. את הקובץ המלא פותחים בלשונית חדשה.</Text>}
    </div>
  );
}

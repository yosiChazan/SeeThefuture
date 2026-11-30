import { Button, Group } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconFileSpreadsheet, IconFileTypePdf } from '@tabler/icons-react';
import { useState } from 'react';

// A list as shown, after its filters and sort, to Excel or PDF (SPEC decision 215). Excel: one
// sheet, right to left, a bold header row. PDF: an A4 landscape picture of a plain table (so the
// Hebrew is drawn as the browser draws it), page after page, with the title and filters on top.

type Cell = string | number | null;
const stamp = () => new Date().toLocaleDateString('he-IL').replace(/\./g, '-');

async function toExcel(title: string, headers: string[], rows: Cell[][]) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(title.slice(0, 30), { views: [{ rightToLeft: true, state: 'frozen', ySplit: 1 }] });
  ws.addRow(headers).font = { bold: true };
  for (const r of rows) ws.addRow(r.map((v) => v ?? ''));
  ws.columns.forEach((c, i) => { c.width = Math.min(60, Math.max(10, ...[headers[i], ...rows.map((r) => r[i])].map((v) => String(v ?? '').length + 2))); });
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: headers.length } };
  const blob = new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  save(blob, `${title} ${stamp()}.xlsx`);
}

async function toPdf(title: string, subtitle: string, headers: string[], rows: Cell[][]) {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')]);
  const esc = (v: Cell) => String(v ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]!));
  const box = document.createElement('div');
  box.dir = 'rtl';
  box.style.cssText = 'position:fixed;left:-10000px;top:0;width:1400px;background:#fff;padding:24px;font-family:Heebo,Arial,sans-serif;color:#212529;font-size:13px';
  box.innerHTML = `<div style="font-size:20px;font-weight:700">${esc(title)}</div><div style="color:#666;margin:4px 0 12px">${esc(subtitle)} · ${rows.length} שורות · ${new Date().toLocaleDateString('he-IL')}</div>
    <table style="border-collapse:collapse;width:100%"><thead><tr>${headers.map((h) => `<th style="text-align:right;border-bottom:2px solid #1c7ed6;padding:5px 6px;background:#f1f3f5">${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r, i) => `<tr style="background:${i % 2 ? '#f8f9fa' : '#fff'}">${r.map((v) => `<td style="border-bottom:1px solid #e9ecef;padding:4px 6px;vertical-align:top">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  document.body.appendChild(box);
  try {
    const canvas = await html2canvas(box, { scale: 2, backgroundColor: '#ffffff' });
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' });
    const w = 277, pageH = 190, pxPerMm = canvas.width / w, slice = Math.floor(pageH * pxPerMm);
    for (let y = 0, page = 0; y < canvas.height; y += slice, page++) {
      const part = document.createElement('canvas');
      part.width = canvas.width; part.height = Math.min(slice, canvas.height - y);
      part.getContext('2d')!.drawImage(canvas, 0, y, canvas.width, part.height, 0, 0, canvas.width, part.height);
      if (page) doc.addPage();
      doc.addImage(part.toDataURL('image/jpeg', 0.9), 'JPEG', 10, 10, w, part.height / pxPerMm);
    }
    save(doc.output('blob'), `${title} ${stamp()}.pdf`);
  } finally { box.remove(); }
}

function save(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
}

export function ExportButtons({ title, subtitle, headers, rows }: { title: string; subtitle: string; headers: string[]; rows: () => Cell[][] }) {
  const [busy, setBusy] = useState<'xlsx' | 'pdf' | null>(null);
  const run = async (kind: 'xlsx' | 'pdf') => {
    setBusy(kind);
    try { kind === 'xlsx' ? await toExcel(title, headers, rows()) : await toPdf(title, subtitle, headers, rows()); }
    catch (e) { notifications.show({ color: 'red', title: 'הייצוא נכשל', message: (e as Error).message }); }
    finally { setBusy(null); }
  };
  return (
    <Group gap={6}>
      <Button size="xs" variant="default" leftSection={<IconFileSpreadsheet size={14} />} loading={busy === 'xlsx'} disabled={!!busy} onClick={() => run('xlsx')}>אקסל</Button>
      <Button size="xs" variant="default" leftSection={<IconFileTypePdf size={14} />} loading={busy === 'pdf'} disabled={!!busy} onClick={() => run('pdf')}>PDF</Button>
    </Group>
  );
}

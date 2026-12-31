import * as CFB from 'cfb';
import { FormatError } from './types.ts';

// The cells of the first worksheet of an old Excel file (.xls, BIFF8), the format Libra
// Internet Banking exports its statements in (decision 293). exceljs reads only .xlsx, so
// this reads the few record types such an export uses: shared strings, text, numbers (also
// RK and MULRK) and cached formula results. Anything else is skipped. Rows and columns are
// 0-based; an empty cell is null.

export type XlsValue = string | number | null;

const R = { BOF: 0x0809, EOF: 0x000a, SST: 0x00fc, CONTINUE: 0x003c, LABELSST: 0x00fd, LABEL: 0x0204, NUMBER: 0x0203, RK: 0x027e, MULRK: 0x00bd, FORMULA: 0x0006, STRING: 0x0207 };

function rk(v: DataView, o: number): number {
  const raw = v.getInt32(o, true);
  let n: number;
  if (raw & 0x02) n = raw >> 2;
  else {
    const b = new DataView(new ArrayBuffer(8));
    b.setInt32(4, raw & ~0x03, true);
    n = b.getFloat64(0, true);
  }
  return raw & 0x01 ? n / 100 : n;
}

// A run of bytes spread over a record and its CONTINUE records: strings of the shared string
// table may be cut between two records, and the characters then restart with a flags byte.
class Segments {
  private i = 0; private o = 0;
  private parts: Uint8Array[];
  constructor(parts: Uint8Array[]) { this.parts = parts; }
  private here() { while (this.i < this.parts.length && this.o >= this.parts[this.i].length) { this.i++; this.o = 0; } return this.parts[this.i]; }
  byte() { const p = this.here(); if (!p) throw new FormatError('קובץ ה-xls קטוע (טבלת המחרוזות)'); return p[this.o++]; }
  u16() { return this.byte() | (this.byte() << 8); }
  u32() { return (this.u16() | (this.u16() << 16)) >>> 0; }
  skip(n: number) { for (let k = 0; k < n; k++) this.byte(); }
  chars(count: number, high: boolean): string {
    let s = '';
    let wide = high;
    for (let k = 0; k < count; k++) {
      if (this.o >= (this.parts[this.i]?.length ?? 0)) { this.here(); wide = (this.byte() & 0x01) === 1; }
      s += String.fromCharCode(wide ? this.u16() : this.byte());
    }
    return s;
  }
  string(): string {
    const cch = this.u16(); const flags = this.byte();
    const runs = flags & 0x08 ? this.u16() : 0;
    const ext = flags & 0x04 ? this.u32() : 0;
    const s = this.chars(cch, (flags & 0x01) === 1);
    this.skip(runs * 4 + ext);
    return s;
  }
}

function shortString(b: Uint8Array, o: number): string {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const cch = v.getUint16(o, true); const high = b[o + 2] & 0x01;
  let s = '';
  for (let k = 0; k < cch; k++) s += String.fromCharCode(high ? v.getUint16(o + 3 + 2 * k, true) : b[o + 3 + k]);
  return s;
}

export function readXls(data: Uint8Array): XlsValue[][] {
  let file: CFB.CFB$Container;
  try { file = CFB.read(data, { type: 'buffer' }); } catch { throw new FormatError('הקובץ אינו קובץ Excel ישן (xls).'); }
  const entry = CFB.find(file, 'Workbook') ?? CFB.find(file, 'Book');
  if (!entry?.content) throw new FormatError('בקובץ ה-xls אין חוברת עבודה.');
  const w = entry.content instanceof Uint8Array ? entry.content : Uint8Array.from(entry.content as ArrayLike<number>);
  const view = new DataView(w.buffer, w.byteOffset, w.byteLength);

  const records: { type: number; body: Uint8Array }[] = [];
  for (let o = 0; o + 4 <= w.length;) {
    const type = view.getUint16(o, true); const len = view.getUint16(o + 2, true);
    records.push({ type, body: w.subarray(o + 4, o + 4 + len) });
    o += 4 + len;
  }

  const sst: string[] = [];
  const rows: XlsValue[][] = [];
  const set = (r: number, c: number, v: XlsValue) => { (rows[r] ??= [])[c] = v; };
  let bofs = 0; let pendingString: [number, number] | null = null;
  for (let k = 0; k < records.length; k++) {
    const { type, body } = records[k];
    const v = new DataView(body.buffer, body.byteOffset, body.byteLength);
    if (type === R.BOF) { bofs++; if (bofs > 2) break; continue; }   // the globals, then the first sheet
    if (type === R.SST) {
      const parts = [body.subarray(8)];
      while (records[k + 1]?.type === R.CONTINUE) parts.push(records[++k].body);
      const seg = new Segments(parts); const n = v.getUint32(4, true);
      for (let i = 0; i < n; i++) sst.push(seg.string());
      continue;
    }
    if (bofs < 2) continue;
    if (type === R.EOF) break;
    const r = body.length >= 4 ? v.getUint16(0, true) : 0; const c = body.length >= 4 ? v.getUint16(2, true) : 0;
    if (type === R.LABELSST) set(r, c, sst[v.getUint32(6, true)] ?? '');
    else if (type === R.LABEL) set(r, c, shortString(body, 6));
    else if (type === R.NUMBER) set(r, c, v.getFloat64(6, true));
    else if (type === R.RK) set(r, c, rk(v, 6));
    else if (type === R.MULRK) {
      const last = v.getUint16(body.length - 2, true);
      for (let col = c, o = 4; col <= last; col++, o += 6) set(r, col, rk(v, o + 2));
    } else if (type === R.FORMULA) {
      if (v.getUint16(12, true) === 0xffff) { if (body[6] === 0) pendingString = [r, c]; }
      else set(r, c, v.getFloat64(6, true));
    } else if (type === R.STRING && pendingString) {
      set(pendingString[0], pendingString[1], shortString(body, 0)); pendingString = null;
    }
  }
  if (bofs < 2) throw new FormatError('בקובץ ה-xls אין גיליון.');
  let width = 0;
  for (let i = 0; i < rows.length; i++) width = Math.max(width, rows[i]?.length ?? 0);
  return Array.from(rows, (x) => Array.from({ length: width }, (_, i) => {
    const val = x?.[i];
    return typeof val === 'string' ? (val.trim() || null) : (val ?? null);
  }));
}

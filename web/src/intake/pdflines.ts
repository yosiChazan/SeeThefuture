// The text of a PDF page as lines of cells, for adapters that read PDF reports (a bank
// statement, decision 293). pdf.js gives each run of text with its position; runs whose
// baselines are within a point or two of each other are one line, read left to right.
// Kept free of pdf.js itself so it runs in the tests; web/src/lib/pdftext.ts feeds it.

export interface PdfCell { x: number; s: string }
export interface PdfLine { page: number; y: number; cells: PdfCell[] }

// One text run as pdf.js reports it (TextItem: transform[4] is x, transform[5] is y).
export interface PdfItem { str: string; transform: number[] }

export function groupLines(pages: PdfItem[][], tolerance = 2.5): PdfLine[] {
  const out: PdfLine[] = [];
  pages.forEach((items, i) => {
    const runs = items.filter((t) => t.str.trim())
      .map((t) => ({ x: Math.round(t.transform[4] * 100) / 100, y: t.transform[5], s: t.str.trim() }))
      .sort((a, b) => b.y - a.y || a.x - b.x);
    const lines: { y: number; cells: PdfCell[] }[] = [];
    for (const r of runs) {
      const line = lines.find((l) => Math.abs(l.y - r.y) <= tolerance);
      if (line) line.cells.push({ x: r.x, s: r.s });
      else lines.push({ y: r.y, cells: [{ x: r.x, s: r.s }] });
    }
    for (const l of lines.sort((a, b) => b.y - a.y)) {
      out.push({ page: i + 1, y: Math.round(l.y * 100) / 100, cells: l.cells.sort((a, b) => a.x - b.x) });
    }
  });
  return out;
}

export const lineText = (l: PdfLine) => l.cells.map((c) => c.s).join(' ');

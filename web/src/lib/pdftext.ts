// The text of a PDF as lines of cells, read in the browser with pdf.js (loaded on demand).
// For PDF reports such as a Libra bank statement (decision 293); the file stays on this computer.
import { groupLines, type PdfItem, type PdfLine } from '../intake/pdflines';

export async function pdfLines(data: ArrayBuffer): Promise<PdfLine[]> {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  const doc = await pdfjs.getDocument({ data }).promise;
  const pages: PdfItem[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.filter((t): t is PdfItem & typeof t => 'str' in t) as PdfItem[]);
  }
  return groupLines(pages);
}

import { parseGershon } from './gershon.ts';
import { parseItai } from './itai.ts';
import type { Doc } from './docx.ts';
import { parseOfir } from './ofir.ts';
import { FormatError, type Book, type ParseResult } from './types.ts';
import { parseVitaly } from './vitaly.ts';

// Adapters by the `adapter` column of app.import_sources. Sources without one here
// (the hotels, the manual forms) are listed as coming later.
// `drive`: the Drive folder where the office keeps this manager's reports, opened in a new
// tab from the report dialog (SPEC decision 89). The parent folder, so it holds every year.
// `parseDoc`: the report is a Word document (Ofir's, decision 207) rather than a workbook.
// `chat`: the report arrives in WhatsApp and gets a "קליטת דוח" button there (decision 316). Its value
// is a file name pattern, used only to try this adapter first; whether the file fits is the parse.
export const ADAPTERS: Record<string, { parse?: (book: Book, fileName: string) => ParseResult; parseDoc?: (doc: Doc, fileName: string) => ParseResult; accept: string; example: string; drive?: string; chat?: RegExp }> = {
  vitaly_rent_xlsx: { parse: parseVitaly, accept: '.xlsx', example: '2026_RENT_JANUARY_PLC.xlsx', drive: 'https://drive.google.com/drive/folders/1w3D_hm45NPDuieEl-HX4XEf9eZZGL1fN', chat: /rent/i },
  gershon_utilities_xlsx: { parse: parseGershon, accept: '.xlsx', example: 'Utilities_PLC_January_2026.xlsx', drive: 'https://drive.google.com/drive/folders/1a1XSo6lNulaLPijV37KkgxitK2shXl3_', chat: /utilit/i },
  itai_client_xlsx: { parse: parseItai, accept: '.xlsx', example: '<Owner> - properties table.xlsx' },
  ofir_owner_docx: { parseDoc: parseOfir, accept: '.docx', example: 'ניהול חשבונות <בעלים>.docx' },
};

// A workbook from the chat could be either of several reports (Gershon sends his utilities report and
// Vitaly's rent report in the same chat, decision 316). Tries each adapter, the one whose file name
// pattern matches first, and returns the first that reads the file. A report that fits none throws
// FormatError with every adapter's reason, so nothing is imported from a file in another layout.
export function pickAdapter(keys: string[], book: Book, fileName: string): { key: string; result: ParseResult } {
  const ordered = [...keys].sort((a, b) => Number(!!ADAPTERS[b]?.chat?.test(fileName)) - Number(!!ADAPTERS[a]?.chat?.test(fileName)));
  const reasons: string[] = [];
  for (const key of ordered) {
    const parse = ADAPTERS[key]?.parse;
    if (!parse) continue;
    try { return { key, result: parse(book, fileName) }; } catch (e) {
      if (!(e instanceof FormatError)) throw e;
      reasons.push(e.message);
    }
  }
  throw new FormatError(`הקובץ לא מתאים לפורמט של אף דוח: ${reasons.join(' · ')}`);
}

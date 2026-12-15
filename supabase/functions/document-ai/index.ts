// An AI summary of one stored document, only when someone presses the button (SPEC decision 280).
//   POST { document_id }  →  { kind, summary, table: { columns, rows } | null }
//   POST { document_id, question, history?: [{ q, a }] }  →  { answer }   a follow-up question
// The document row and its file are read with the caller's own rights (row-level security and the
// storage policies), so only a document they may open is summarized, and a sensitive one only for
// whoever may see sensitive documents. Each summary is logged as an opening of the document.
// The summary is kept in app.document_summaries (decision 281), guarded like the document;
// follow-up questions and answers are not stored. Staff who completed their second step only.
// Secret: ANTHROPIC_API_KEY.

import Anthropic from 'npm:@anthropic-ai/sdk';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { encodeBase64 } from 'jsr:@std/encoding@1/base64';
import { unzipSync, strFromU8 } from 'npm:fflate@0.8.2';
import * as XLSX from 'npm:xlsx@0.18.5';

const env = (k: string) => Deno.env.get(k) ?? '';
const MODEL = 'claude-opus-5-5';
const MAX_BYTES = 20 * 1024 * 1024;   // the request to the AI carries the file in base64 (+33%)
const MAX_TEXT = 300_000;             // characters of text taken from a Word, Excel or text file
const ADMIN = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false }, db: { schema: 'app' } });
// Every AI call is counted (decision 265): what for, who, the model and the tokens; no content.
// deno-lint-ignore no-explicit-any
async function logCall(kind: string, res: any, userId: string | null, refId: string | null) {
  try {
    const u = res?.usage ?? {};
    await ADMIN.from('ai_calls').insert({ kind, user_id: userId, ref_id: refId, model: res?.model ?? null,
      input_tokens: u.input_tokens ?? 0, output_tokens: u.output_tokens ?? 0, cache_tokens: (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) });
  } catch { /* counting never stops an answer */ }
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['kind', 'summary', 'table'],
  properties: {
    kind: { type: 'string' },
    summary: { type: 'string' },
    table: {
      anyOf: [{ type: 'null' }, {
        type: 'object', additionalProperties: false, required: ['columns', 'rows'],
        properties: { columns: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } } },
      }],
    },
  },
};

const ABOUT = 'See the Future is an Israeli company that manages apartments abroad (Ukraine, Romania, Georgia, Greece) for Israeli owners; local managers run the apartments and send reports. Its documents include purchase and lease contracts, powers of attorney, land registry extracts, passports and ID cards, bank papers, utility bills, managers\' reports, receipts and photos, in Hebrew, English, Ukrainian, Russian, Romanian, Georgian or Greek.';

// XML of a Word or PowerPoint file to plain text: a paragraph per line, tables cell by cell.
const xmlText = (xml: string) => xml
  .replace(/<w:tab\/>|<\/w:tc>/g, '\t').replace(/<w:br[^>]*\/>|<\/w:p>|<\/a:p>/g, '\n')
  .replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  .replace(/\n{3,}/g, '\n\n').trim();

// deno-lint-ignore no-explicit-any
type Block = any;
// The file as the AI reads it: a PDF or a picture as itself, an Office file or text as its text.
function toBlock(name: string, mime: string, bytes: Uint8Array): Block | string {
  const ext = (name.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase();
  const cache = { type: 'ephemeral' };
  const text = (t: string) => {
    if (!t.trim()) return 'לא נמצא טקסט בקובץ';
    return { type: 'document', title: name, source: { type: 'text', media_type: 'text/plain', data: t.slice(0, MAX_TEXT) }, cache_control: cache };
  };
  if (ext === 'pdf' || mime === 'application/pdf') {
    return { type: 'document', title: name, source: { type: 'base64', media_type: 'application/pdf', data: encodeBase64(bytes) }, cache_control: cache };
  }
  const img: Record<string, string> = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' };
  const imgType = img[ext] ?? (Object.values(img).includes(mime) ? mime : '');
  if (imgType) {
    if (bytes.length > 5 * 1024 * 1024) return 'התמונה גדולה מ-5MB, וה-AI לא מקבל תמונה כזו';
    return { type: 'image', source: { type: 'base64', media_type: imgType, data: encodeBase64(bytes) }, cache_control: cache };
  }
  try {
    if (ext === 'docx' || ext === 'docm') {
      const z = unzipSync(bytes, { filter: (f) => /^word\/(document|footnotes|header\d*|footer\d*)\.xml$/.test(f.name) });
      const main = z['word/document.xml'];
      if (!main) return 'הקובץ לא נקרא כמסמך Word';
      return text([main, ...Object.entries(z).filter(([k]) => k !== 'word/document.xml').map(([, v]) => v)].map((u) => xmlText(strFromU8(u))).join('\n\n'));
    }
    if (ext === 'pptx') {
      const z = unzipSync(bytes, { filter: (f) => /^ppt\/slides\/slide\d+\.xml$/.test(f.name) });
      const slides = Object.keys(z).sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
      return text(slides.map((k, i) => `שקופית ${i + 1}:\n${xmlText(strFromU8(z[k]))}`).join('\n\n'));
    }
    if (['xlsx', 'xlsm', 'xls', 'xlsb', 'ods'].includes(ext)) {
      const wb = XLSX.read(bytes, { type: 'array', cellDates: true });
      return text(wb.SheetNames.map((s) => `גיליון "${s}":\n${XLSX.utils.sheet_to_csv(wb.Sheets[s], { blankrows: false })}`).join('\n\n'));
    }
    if (['txt', 'csv', 'md', 'json', 'xml', 'html', 'htm', 'eml'].includes(ext) || mime.startsWith('text/')) {
      return text(new TextDecoder().decode(bytes));
    }
  } catch { return 'הקובץ לא נקרא (פגום או מוגן בסיסמה)'; }
  return `אין סיכום AI לקובץ מסוג ${ext ? `.${ext}` : 'הזה'}. אפשר לסכם PDF, תמונה, Word, Excel, PowerPoint וטקסט`;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  if (!env('ANTHROPIC_API_KEY')) return reply(503, { error: 'ANTHROPIC_API_KEY is not set' });
  const caller = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } }, auth: { persistSession: false }, db: { schema: 'app' },
  });
  const { data: me } = await caller.auth.getUser();
  const [staff, mfa] = await Promise.all([caller.rpc('is_staff'), caller.rpc('mfa_verified')]);
  if (!me?.user || staff.data !== true || mfa.data !== true) return reply(403, { error: 'staff only' });
  // deno-lint-ignore no-explicit-any
  let b: any;
  try { b = await req.json(); } catch { return reply(400, { error: 'bad request' }); }
  const id = String(b.document_id ?? '');

  const { data: doc } = await caller.from('documents').select('id, storage_path, file_name, doc_type').eq('id', id).maybeSingle();
  if (!doc) return reply(404, { error: 'המסמך לא נמצא, או שאין לך הרשאה לראות אותו' });
  const name = doc.file_name ?? doc.storage_path.split('/').pop() ?? 'file';
  const file = await caller.storage.from('documents').download(doc.storage_path);
  if (file.error || !file.data) return reply(404, { error: 'הקובץ לא נפתח' });
  if (file.data.size > MAX_BYTES) return reply(413, { error: 'הקובץ גדול מ-20MB, ולכן אין לו סיכום AI' });
  const block = toBlock(name, file.data.type ?? '', new Uint8Array(await file.data.arrayBuffer()));
  if (typeof block === 'string') return reply(415, { error: block });
  await caller.rpc('log_document_access', { doc: doc.id });
  const head = { type: 'text', text: `File name: ${name}\nType in the system: ${doc.doc_type}` };

  // A follow-up question about the same document: answered from the document only, with the
  // questions asked before; nothing is stored.
  if (typeof b.question === 'string' && b.question.trim()) {
    try {
      const turns: { role: 'user' | 'assistant'; content: string | Block[] }[] = [];
      for (const h of (Array.isArray(b.history) ? b.history : []).slice(-10)) {
        if (h?.q && h?.a) turns.push({ role: 'user', content: String(h.q).slice(0, 2000) }, { role: 'assistant', content: String(h.a).slice(0, 4000) });
      }
      turns.push({ role: 'user', content: String(b.question).slice(0, 2000) });
      turns[0] = { role: 'user', content: [head, block, { type: 'text', text: turns[0].content as string }] };
      const res = await new Anthropic().beta.messages.create({
        model: MODEL, max_tokens: 3000,
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        output_config: { effort: 'low' },
        system: `${ABOUT} You answer the office staff about one document, given with the first question. Answer in Hebrew, short and concrete, only from what the document says; quote names, numbers and dates as written (names in their original spelling). When the answer is not in the document, say so plainly. No greetings.`,
        messages: turns,
        // deno-lint-ignore no-explicit-any
      } as any);
      await logCall('document_question', res, me.user.id, doc.id);
      if (res.stop_reason === 'refusal') return reply(422, { error: 'ה-AI לא ענה על השאלה' });
      // deno-lint-ignore no-explicit-any
      const t = res.content.find((x: any) => x.type === 'text') as { text: string } | undefined;
      return reply(200, { answer: t?.text?.trim() ?? '' });
    } catch (e) { return reply(500, { error: (e as Error).message }); }
  }

  try {
    const res = await new Anthropic().beta.messages.create({
      model: MODEL, max_tokens: 4000,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: `${ABOUT} You summarize one document for the office staff. Write in Hebrew; keep names of people, companies and places in their original spelling, and quote numbers, amounts with currency, and dates as written. kind: what the document is, in a few Hebrew words (e.g. "חוזה שכירות", "ייפוי כוח", "חשבון חשמל", "דוח חודשי של מנהל"), adding its language when it is not Hebrew (e.g. "חוזה שכירות, ברומנית"). summary: a short summary (3-10 sentences or short lines starting with "• "): who the parties are, what it is about, the key terms, amounts and dates, obligations and deadlines, and anything unusual the office should notice (missing signatures, expiry, mismatches). Concrete; no greetings or filler; do not invent facts; when a part cannot be read, say so. table: when the document holds data that reads best as a table (payments, dates, apartments, line items, parties and their details), give it as columns and rows of short strings in Hebrew; otherwise null.`,
      messages: [{ role: 'user', content: [head, block] }],
      // deno-lint-ignore no-explicit-any
    } as any);
    await logCall('document_summary', res, me.user.id, doc.id);
    if (res.stop_reason === 'refusal') return reply(422, { error: 'ה-AI לא סיכם את המסמך' });
    // deno-lint-ignore no-explicit-any
    const t = res.content.find((x: any) => x.type === 'text') as { text: string } | undefined;
    const out = JSON.parse(t?.text ?? '{}');
    // Kept with the document (decision 281), so the next person reads it without asking again.
    const saved = await ADMIN.from('document_summaries').upsert({
      document_id: doc.id, kind: out.kind ?? null, summary: String(out.summary ?? ''), data_table: out.table ?? null,
      model: res.model ?? MODEL, created_by: me.user.id, created_at: new Date().toISOString(),
    });
    return reply(200, { ...out, saved_at: saved.error ? null : new Date().toISOString() });
  } catch (e) { return reply(500, { error: (e as Error).message }); }
});

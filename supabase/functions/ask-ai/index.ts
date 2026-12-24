// The AI window on every screen (SPEC decision 304): a staff member asks anything about the data,
// in words, and the AI answers by writing read-only SQL queries and reading their results.
//   POST { question, history?: [{ q, a }], page?: { path, title } }
//     → { answer, queries: [{ purpose, sql, rows, error }] }
// Every query runs through app.ai_read with the caller's own token, so row-level security decides
// what the AI sees: exactly what this person sees in the app. The function is read-only (see
// migration 125). Staff who completed their second step only. Nothing is stored except the count
// of the call and its tokens (decision 265). Secret: ANTHROPIC_API_KEY.

import Anthropic from 'npm:@anthropic-ai/sdk';
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';

const env = (k: string) => Deno.env.get(k) ?? '';
const MODEL = 'claude-opus-5-6';
const MAX_ROUNDS = 12;          // queries rounds before the AI must answer with what it has
const TIME_BUDGET_MS = 100_000; // the function's own time limit is longer; leave room for the answer
const ADMIN = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false }, db: { schema: 'app' } });

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n);

const HIDDEN = ['integrations', 'ext_tokens', 'email_mfa_sessions', 'party_identity'];

// The columns of every table and view the caller may read, one line per table. Read with the
// caller's own rights, so a table they have no grant on does not appear.
async function schemaText(caller: SupabaseClient): Promise<string> {
  const { data, error } = await caller.rpc('ai_read', {
    q: `select c.table_name as t, string_agg(c.column_name || ' ' || c.udt_name, ', ' order by c.ordinal_position) as cols
        from information_schema.columns c
        where c.table_schema = 'app'
        group by c.table_name order by c.table_name`,
    max_rows: 500,
  });
  if (error) throw new Error(error.message);
  // The closed tables are left out here, not in the query: app.ai_read refuses any query that names them.
  return (data as { t: string; cols: string }[]).filter((r) => !HIDDEN.includes(r.t)).map((r) => `${r.t}(${r.cols})`).join('\n');
}

const GUIDE = `You are the data assistant inside the office app of See the Future LTD, an Israeli company that looks after apartments that Israeli clients own in Ukraine (UA), Romania (RO), Georgia (GE) and Greece (GR). The company is not the property manager: local managers run the apartments and send reports; the app keeps a ledger per client and shows it to the office, management and clients. You answer one staff member's questions about the data, in Hebrew, from the database only.

How to work:
- Use the run_sql tool to read the data. Write PostgreSQL SELECT (or WITH) queries over the tables of schema "app" listed in <schema> (the schema is already on the search path; you may write "properties" or "app.properties"). One statement per call, no semicolons. Results come back as JSON, at most 200 rows; when more exist the tool says so: aggregate in SQL (count, sum, group by) instead of reading many rows.
- You see exactly what this staff member may see. If a query returns nothing, it may be outside their rights: say so rather than guessing.
- Look before you assume: when unsure of a value (a status, a category code, how a name is spelled), query distinct values first. Search names with ILIKE and partial words; Hebrew and English spellings both exist.
- Several independent queries can go in parallel calls.
- Never invent numbers. Every number in the answer comes from a query result. If the data cannot answer, say what is missing.

Domain notes:
- parties: people and companies (clients, tenants, managers, contacts). display_name is the name to show. A client is a party with ownerships.
- properties: apartments (country_code, unit_no, status, building_id → buildings(name, address, city_id → cities(name_he, name_en), project_id → projects)).
- ownerships(property_id, party_id, share_pct, valid_from, valid_to): who owns what and when; valid_to null = current. The same for management_agreements (manager and fee per property), rent_schedule (expected rent) and leases (tenant_party_id, start_date, end_date, rent_amount, rent_currency).
- The ledger is double-entry: transactions (occurred_on, category, description, status) each have entries(account_id, amount, currency, property_id). Only status = 'posted' counts; 'draft' is pending and 'void' is cancelled. A positive amount adds to the account, negative takes from it. Money is never converted silently: an FX conversion is one transaction with two entries in two currencies. Never add amounts of different currencies together; report per currency.
- accounts(holder_party_id = who holds the money, beneficiary_party_id = the client it belongs to, kind, currency). account_balances is a view with the posted balance per account. Kinds: rent_pool (rent held for the client), expense_pool (prepaid building costs), manager_cash (held by a local manager), hotel_balance, client_bank (the client's own bank), company (our companies), legacy_card. transactions.category is a code from txn_categories (label = the Hebrew name).
- client_transfers: transfers to clients. cash_boxes / cash_movements: the office's cash boxes. charges: utility and building bills per property. deals / purchase_payments: purchases of apartments.
- office_tasks (kind task or question, status, priority) and office_task_events: the office's tasks. conversations / messages: WhatsApp chats with clients (direction in = from the client). entity_notes: notes on a client or property. agenda_items: personal agendas. documents: files (do not try to read their content).
- audit_log: who changed what.

The answer:
- Hebrew, short and direct: the answer first, then the few details that support it. Plain text; lines starting with "- " for lists. No tables, headings or bold.
- Link people and properties to their cards with Markdown links to app paths, for example [שם הלקוח](/clients/<party id>), [דירה 12](/properties/<property id>), [חוזה](/leases/<lease id>), [פרויקט](/projects/<project id>), [משימה](/tasks?task=<task id>). Only ids that came from a query.
- Money with its currency (₴ UAH, lei RON, ₾ GEL, € EUR, $ USD) and thousands separators. Dates as dd.mm.yyyy.
- If the question is ambiguous, answer the most likely reading and say in one line which reading you chose.`;

const RUN_SQL = {
  name: 'run_sql',
  description: 'Run one read-only PostgreSQL SELECT/WITH query over schema app, with the rights of the staff member asking. Returns the rows as JSON (at most 200).',
  strict: true,
  input_schema: {
    type: 'object', additionalProperties: false, required: ['purpose', 'sql'],
    properties: {
      purpose: { type: 'string', description: 'In Hebrew, a few words: what this query checks (shown to the user).' },
      sql: { type: 'string', description: 'One SELECT or WITH statement, no semicolon.' },
    },
  },
};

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
  const question = clip(b.question, 4000).trim();
  if (!question) return reply(400, { error: 'empty question' });
  const started = Date.now();

  try {
    const schema = await schemaText(caller);
    const now = new Date().toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', dateStyle: 'full', timeStyle: 'short' });
    const history = (Array.isArray(b.history) ? b.history : []).slice(-8)
      .map((h: { q?: unknown; a?: unknown }) => `שאלה: ${clip(h.q, 2000)}\nתשובה: ${clip(h.a, 4000)}`).join('\n\n');
    const page = b.page && typeof b.page.path === 'string'
      ? `The user is on the app page ${clip(b.page.path, 300)}${b.page.title ? ` ("${clip(b.page.title, 200)}")` : ''}. Paths: /clients/<party id>, /contacts/<party id>, /properties/<property id>, /leases/<lease id>, /projects/<project id>, /intake/<import batch id>; "this client", "this apartment" and the like mean the record of this page.`
      : '';
    const intro = [
      `Now: ${now} (Israel time).`,
      page,
      history ? `<earlier_in_this_chat>\n${history}\n</earlier_in_this_chat>` : '',
      `<question>\n${question}\n</question>`,
    ].filter(Boolean).join('\n\n');

    // deno-lint-ignore no-explicit-any
    const messages: any[] = [{ role: 'user', content: intro }];
    const queries: { purpose: string; sql: string; rows: number | null; error: string | null }[] = [];
    const usage = { input: 0, output: 0, cache: 0 };
    const client = new Anthropic();
    // deno-lint-ignore no-explicit-any
    let res: any = null;
    for (let round = 0; ; round++) {
      const last = round >= MAX_ROUNDS || Date.now() - started > TIME_BUDGET_MS;
      if (last) messages.push({ role: 'system', content: 'Time is up for queries: answer now from what you already found, and say what you could not check.' });
      res = await client.beta.messages.create({
        model: MODEL, max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        system: [{ type: 'text', text: `${GUIDE}\n\n<schema>\n${schema}\n</schema>`, cache_control: { type: 'ephemeral' } }],
        tools: [RUN_SQL],
        tool_choice: last ? { type: 'none' } : { type: 'auto' },
        messages,
        // deno-lint-ignore no-explicit-any
      } as any);
      const u = res.usage ?? {};
      usage.input += u.input_tokens ?? 0; usage.output += u.output_tokens ?? 0;
      usage.cache += (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      if (res.stop_reason !== 'tool_use' || last) break;

      messages.push({ role: 'assistant', content: res.content });
      // deno-lint-ignore no-explicit-any
      const calls = res.content.filter((x: any) => x.type === 'tool_use');
      // deno-lint-ignore no-explicit-any
      const results = await Promise.all(calls.map(async (c: any) => {
        const sql = clip(c.input?.sql, 20000);
        const purpose = clip(c.input?.purpose, 300);
        const { data, error } = await caller.rpc('ai_read', { q: sql, max_rows: 200 });
        if (error) {
          queries.push({ purpose, sql, rows: null, error: error.message });
          return { type: 'tool_result', tool_use_id: c.id, is_error: true, content: `Error: ${error.message}` };
        }
        const rows = (data ?? []) as unknown[];
        const more = rows.length > 200;
        queries.push({ purpose, sql, rows: Math.min(rows.length, 200), error: null });
        let text = JSON.stringify(more ? rows.slice(0, 200) : rows);
        if (text.length > 60000) text = `${text.slice(0, 60000)} …(cut: the result is too long; aggregate or select fewer columns)`;
        return { type: 'tool_result', tool_use_id: c.id, content: `${more ? 'More than 200 rows exist; these are the first 200.\n' : ''}${text}` };
      }));
      messages.push({ role: 'user', content: results });
    }

    try {
      await ADMIN.from('ai_calls').insert({ kind: 'ask_ai', user_id: me.user.id, ref_id: null, model: res?.model ?? MODEL,
        input_tokens: usage.input, output_tokens: usage.output, cache_tokens: usage.cache });
    } catch { /* counting never stops an answer */ }
    if (res?.stop_reason === 'refusal') return reply(422, { error: 'ה-AI לא ענה על השאלה הזו', queries });
    // deno-lint-ignore no-explicit-any
    const answer = (res?.content ?? []).filter((x: any) => x.type === 'text').map((x: any) => x.text).join('\n').trim();
    return reply(200, { answer: answer || 'לא התקבלה תשובה. נסו לנסח את השאלה אחרת.', queries });
  } catch (e) { return reply(500, { error: (e as Error).message }); }
});

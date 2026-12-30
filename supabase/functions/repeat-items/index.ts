// An item bought again for the same apartment (SPEC decision 328).
//   POST { batch_id }  →  { rows_checked, warnings }
// Compares each expense row of a manager's report with the posted expenses of the same apartment
// in the last 3 years and keeps what it found in app.repeat_warnings (replacing an earlier check
// of the same report). The rows and the history are read with the caller's own rights (row-level
// security); only the result is written with the service key. Staff who completed their second
// step only. Every call is counted (decision 265). Secret: ANTHROPIC_API_KEY.

import Anthropic from 'npm:@anthropic-ai/sdk';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { itemCategories, keep, prompt, since, SCHEMA, SYSTEM, type Match, type NewRow, type PastItem } from './logic.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
const MODEL = 'claude-opus-5-5';
const ADMIN = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false }, db: { schema: 'app' } });

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

interface Entry { amount: number; currency: string; account_id: string | null }
// What a movement cost the apartment, per currency, never converted.
const sum = (entries: Entry[]) => {
  const m = new Map<string, number>();
  for (const e of entries) if (e.account_id) m.set(e.currency, (m.get(e.currency) ?? 0) + Math.abs(Number(e.amount)));
  return [...m.entries()].map(([c, v]) => `${v.toFixed(2)} ${c}`).join(' + ') || '?';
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
  const batchId = String(b.batch_id ?? '');
  if (!/^[0-9a-f-]{36}$/.test(batchId)) return reply(400, { error: 'batch_id' });

  try {
    const { data: batch } = await caller.from('import_batches').select('id').eq('id', batchId).maybeSingle();
    if (!batch) return reply(404, { error: 'הדוח לא נמצא' });
    const [{ data: rawRows, error: rErr }, { data: cats, error: cErr }] = await Promise.all([
      caller.from('import_rows').select('id, property_id, proposed, raw, match_status').eq('batch_id', batchId),
      caller.from('txn_categories').select('code, expense'),
    ]);
    if (rErr || cErr) throw rErr ?? cErr;
    const items = itemCategories(cats ?? []);
    // deno-lint-ignore no-explicit-any
    const rows: NewRow[] = (rawRows ?? []).filter((r: any) => r.property_id && r.proposed && items.has(r.proposed.category)
        && (r.match_status === 'matched' || r.match_status === 'unmatched'))
      // deno-lint-ignore no-explicit-any
      .map((r: any) => ({
        id: r.id, property_id: r.property_id, occurred_on: r.proposed.occurred_on,
        description: [r.proposed.description, r.raw?.description, r.raw?.text].filter((x) => typeof x === 'string' && x).filter((x, i, a) => a.indexOf(x) === i).join(' · '),
        amount: sum(r.proposed.entries.map((e: Entry & { account?: unknown }) => ({ ...e, account_id: e.account ? 'x' : null }))),
      }));

    let found: Match[] = [];
    if (rows.length) {
      const from = since(rows, new Date().toISOString().slice(0, 10));
      const props = [...new Set(rows.map((r) => r.property_id))];
      const { data: es, error } = await caller.from('entries')
        .select('property_id, amount, currency, account_id, transaction:transactions!inner(id, occurred_on, category, description, status, import_batch_id)')
        .in('property_id', props).eq('transaction.status', 'posted').gte('transaction.occurred_on', from).limit(5000);
      if (error) throw error;
      const byTxn = new Map<string, { t: { id: string; occurred_on: string; category: string; description: string | null; import_batch_id: string | null }; property_id: string; entries: Entry[] }>();
      // deno-lint-ignore no-explicit-any
      for (const e of (es ?? []) as any[]) {
        const t = e.transaction;
        if (!items.has(t.category) || t.import_batch_id === batchId) continue;
        const k = `${t.id}|${e.property_id}`;
        if (!byTxn.has(k)) byTxn.set(k, { t, property_id: e.property_id, entries: [] });
        byTxn.get(k)!.entries.push(e);
      }
      const past: PastItem[] = [...byTxn.values()].map(({ t, property_id, entries }) => ({
        transaction_id: t.id, property_id, occurred_on: t.occurred_on, description: t.description ?? '', amount: sum(entries),
      })).sort((a, z) => a.occurred_on.localeCompare(z.occurred_on));

      if (past.length) {
        const res = await new Anthropic().beta.messages.create({
          model: MODEL, max_tokens: 4000,
          betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
          output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
          system: SYSTEM,
          messages: [{ role: 'user', content: prompt(rows, past) }],
          // deno-lint-ignore no-explicit-any
        } as any);
        try {
          const u = res?.usage ?? {};
          await ADMIN.from('ai_calls').insert({ kind: 'repeat_items', user_id: me.user.id, ref_id: batchId, model: res?.model ?? null,
            input_tokens: u.input_tokens ?? 0, output_tokens: u.output_tokens ?? 0, cache_tokens: (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) });
        } catch { /* counting never stops an answer */ }
        if (res.stop_reason === 'refusal') return reply(422, { error: 'ה-AI לא ענה' });
        // deno-lint-ignore no-explicit-any
        const t = res.content.find((x: any) => x.type === 'text') as { text: string } | undefined;
        found = keep(JSON.parse(t?.text ?? '{}').matches ?? [], rows, past);
      }
    }

    // The new check replaces the earlier one of the same report.
    const ids = (rawRows ?? []).map((r: { id: string }) => r.id);
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await ADMIN.from('repeat_warnings').delete().in('row_id', ids.slice(i, i + 200));
      if (error) throw error;
    }
    if (found.length) {
      const { error } = await ADMIN.from('repeat_warnings').insert(found);
      if (error) throw error;
    }
    const { error: upErr } = await ADMIN.from('repeat_checks').upsert({ batch_id: batchId, checked_at: new Date().toISOString(), checked_by: me.user.id, rows_checked: rows.length });
    if (upErr) throw upErr;
    return reply(200, { rows_checked: rows.length, warnings: found.length });
  } catch (e) { return reply(500, { error: (e as Error).message }); }
});

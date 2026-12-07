// An AI summary of a task or question, only when someone presses the button (SPEC decision 222).
//   POST { task_id }  →  { summary, table: { columns, rows } | null }
//   POST { task_id, question, history?: [{ q, a }] }  →  { answer }   a follow-up question (decision 264)
// The task is read with the caller's own rights (row-level security), so only a task they may see
// is summarized; nothing is stored. Staff who completed their second step only.
// Secret: ANTHROPIC_API_KEY.

import Anthropic from 'npm:@anthropic-ai/sdk';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const env = (k: string) => Deno.env.get(k) ?? '';
const MODEL = 'claude-opus-5-5';
const ADMIN = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false }, db: { schema: 'app' } });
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
  type: 'object', additionalProperties: false, required: ['summary', 'table'],
  properties: {
    summary: { type: 'string' },
    table: {
      anyOf: [{ type: 'null' }, {
        type: 'object', additionalProperties: false, required: ['columns', 'rows'],
        properties: { columns: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } } },
      }],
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

  const { data: task } = await caller.from('office_tasks').select('subject, body, status, priority, kind, created_at, created_by').eq('id', String(b.task_id ?? '')).maybeSingle();
  if (!task) return reply(404, { error: 'המשימה לא נמצאה' });
  const [{ data: events }, { data: people }] = await Promise.all([
    caller.from('office_task_events').select('kind, body, data, created_by, created_at').eq('task_id', String(b.task_id)).order('created_at').limit(300),
    caller.rpc('task_people'),
  ]);
  // deno-lint-ignore no-explicit-any
  const names = new Map(((people ?? []) as any[]).map((p) => [p.user_id, p.display_name]));
  const when = (s: string) => new Date(s).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' });
  const history = (events ?? []).map((e) => `[${when(e.created_at)}] ${names.get(e.created_by) ?? 'המערכת'} · ${e.kind}${e.body ? `: ${e.body}` : e.data ? `: ${JSON.stringify(e.data)}` : ''}`).join('\n');
  const text = `${task.kind === 'question' ? 'שאלה' : 'משימה'}: ${task.subject}\nנפתחה: ${when(task.created_at)} ע"י ${names.get(task.created_by) ?? '?'}\nמצב: ${task.status} · עדיפות: ${task.priority}\n\nתוכן:\n${task.body ?? '—'}\n\nהיסטוריה ותגובות:\n${history || '—'}`;

  // A follow-up question about the same task (decision 264): answered from the task only, with the
  // questions asked before; nothing is stored.
  if (typeof b.question === 'string' && b.question.trim()) {
    try {
      const turns: { role: 'user' | 'assistant'; content: string }[] = [];
      for (const h of (Array.isArray(b.history) ? b.history : []).slice(-10)) {
        if (h?.q && h?.a) turns.push({ role: 'user', content: String(h.q).slice(0, 2000) }, { role: 'assistant', content: String(h.a).slice(0, 4000) });
      }
      turns.push({ role: 'user', content: String(b.question).slice(0, 2000) });
      turns[0] = { role: 'user', content: `<task>\n${text}\n</task>\n\n${turns[0].content}` };
      const res = await new Anthropic().beta.messages.create({
        model: MODEL, max_tokens: 2000,
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        output_config: { effort: 'low' },
        system: 'You answer the office staff of See the Future (apartments abroad managed for Israeli owners) about one task or question, given in <task>. Answer in Hebrew, short and concrete, only from what the task and its replies say; when the answer is not there, say so plainly. No greetings.',
        messages: turns,
        // deno-lint-ignore no-explicit-any
      } as any);
      await logCall('task_question', res, me.user.id, String(b.task_id));
      if (res.stop_reason === 'refusal') return reply(422, { error: 'ה-AI לא ענה על השאלה' });
      // deno-lint-ignore no-explicit-any
      const t = res.content.find((x: any) => x.type === 'text') as { text: string } | undefined;
      return reply(200, { answer: t?.text?.trim() ?? '' });
    } catch (e) { return reply(500, { error: (e as Error).message }); }
  }

  try {
    const client = new Anthropic();
    const res = await client.beta.messages.create({
      model: MODEL, max_tokens: 3000,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
      system: 'You summarize one task (or question) of the office of See the Future, a company that manages apartments abroad for Israeli owners, for its staff. Write in Hebrew. summary: a short summary (3-8 sentences or short bullet lines starting with "• "): what the task is, what was done and said so far (who, when), what was decided, what is still open and who should act next. Concrete; no greetings or filler; do not invent facts. table: when the task holds data that reads best as a table (amounts, dates, apartments, people and what each did, open items with owners), give it as columns and rows of short strings in Hebrew; otherwise null.',
      messages: [{ role: 'user', content: `<task>\n${text}\n</task>` }],
      // deno-lint-ignore no-explicit-any
    } as any);
    await logCall('task_summary', res, me.user.id, String(b.task_id));
    if (res.stop_reason === 'refusal') return reply(422, { error: 'ה-AI לא סיכם את המשימה' });
    // deno-lint-ignore no-explicit-any
    const t = res.content.find((x: any) => x.type === 'text') as { text: string } | undefined;
    return reply(200, JSON.parse(t?.text ?? '{}'));
  } catch (e) { return reply(500, { error: (e as Error).message }); }
});

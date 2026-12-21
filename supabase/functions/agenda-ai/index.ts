// The AI of the personal agenda (SPEC decision 294), only when someone presses a button.
//   POST { action: 'propose', source: 'task' | 'chat' | 'note' | 'text', id?, text?, now? }
//     → { title, details, due_at, fixed_time, estimate_minutes, priority, question }
//     A line to add, proposed from an office task, a WhatsApp chat, a note or free text. The person
//     edits and approves it in the app; nothing is written here.
//   POST { action: 'plan', agenda, now? }  →  { now_id, reason, next: [{ id, note }], tip }
//     What to do now, from the caller's own open lines (sent by the app, with its own order).
// The source is read with the caller's own rights (row-level security): only a task, chat or note
// they may see. Staff who completed their second step only. Every call is counted (decision 265).
// Secret: ANTHROPIC_API_KEY.

import Anthropic from 'npm:@anthropic-ai/sdk';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const env = (k: string) => Deno.env.get(k) ?? '';
const MODEL = 'claude-opus-5-5';
const ADMIN = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false }, db: { schema: 'app' } });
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
const nullable = (t: Record<string, unknown>) => ({ anyOf: [{ type: 'null' }, t] });

const PROPOSE = {
  type: 'object', additionalProperties: false,
  required: ['title', 'details', 'due_at', 'fixed_time', 'estimate_minutes', 'priority', 'question'],
  properties: {
    title: { type: 'string' },
    details: nullable({ type: 'string' }),
    due_at: nullable({ type: 'string' }),
    fixed_time: { type: 'boolean' },
    estimate_minutes: nullable({ type: 'integer' }),
    priority: { type: 'string', enum: ['low', 'medium', 'high'] },
    question: nullable({ type: 'string' }),
  },
};
const PLAN = {
  type: 'object', additionalProperties: false, required: ['now_id', 'reason', 'next', 'tip'],
  properties: {
    now_id: nullable({ type: 'string' }),
    reason: { type: 'string' },
    next: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'note'], properties: { id: { type: 'string' }, note: { type: 'string' } } } },
    tip: nullable({ type: 'string' }),
  },
};

const when = (s: string) => new Date(s).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' });
const clip = (s: unknown, n: number) => String(s ?? '').slice(0, n);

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
  const now = typeof b.now === 'string' && !isNaN(Date.parse(b.now)) ? new Date(b.now) : new Date();
  const nowTxt = `${now.toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long' })} (ISO ${now.toISOString()}, Israel time)`;

  try {
    if (b.action === 'plan') {
      const agenda = clip(b.agenda, 20000);
      const res = await new Anthropic().beta.messages.create({
        model: MODEL, max_tokens: 1500,
        betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
        output_config: { effort: 'low', format: { type: 'json_schema', schema: PLAN } },
        system: 'You plan the next steps of one employee of See the Future (an office managing apartments abroad for Israeli owners), from their own agenda in <agenda>. Each line has an id in brackets, its hour or deadline, priority, estimate, and the app\'s own reason; the list is already in the app\'s order, which rises a timed line as its hour comes closer, measured against the average time a line takes. Decide what to do right now. now_id: the id of the line to do now (null if the agenda is empty). reason: one or two short sentences in Hebrew why this one now (time left, priority, what it unblocks). next: up to 4 more ids in the order to do them, each with a very short Hebrew note. tip: one short Hebrew line when something needs attention (two lines clash, a meeting is coming and nothing should be started, a line looks too big to fit before a meeting); else null. Only ids from the agenda. No greetings.',
        messages: [{ role: 'user', content: `<agenda>\n${agenda}\n</agenda>` }],
        // deno-lint-ignore no-explicit-any
      } as any);
      await logCall('agenda_plan', res, me.user.id, null);
      if (res.stop_reason === 'refusal') return reply(422, { error: 'ה-AI לא ענה' });
      // deno-lint-ignore no-explicit-any
      const t = res.content.find((x: any) => x.type === 'text') as { text: string } | undefined;
      return reply(200, JSON.parse(t?.text ?? '{}'));
    }

    if (b.action !== 'propose') return reply(400, { error: 'unknown action' });
    const id = String(b.id ?? '');
    let source = '';
    if (b.source === 'task') {
      const { data: task } = await caller.from('office_tasks').select('subject, body, status, priority, kind, created_at').eq('id', id).maybeSingle();
      if (!task) return reply(404, { error: 'המשימה לא נמצאה' });
      const { data: evs } = await caller.from('office_task_events').select('kind, body, created_at').eq('task_id', id).eq('kind', 'reply').order('created_at', { ascending: false }).limit(15);
      source = `${task.kind === 'question' ? 'שאלה' : 'משימה'} במערכת: ${task.subject}\nנפתחה: ${when(task.created_at)} · מצב: ${task.status} · עדיפות: ${task.priority}\n${clip(task.body, 4000)}\n\nתגובות אחרונות (החדשה קודם):\n${(evs ?? []).map((e) => `- [${when(e.created_at)}] ${clip(e.body, 800)}`).join('\n') || '—'}`;
    } else if (b.source === 'chat') {
      const { data: c } = await caller.from('conversations').select('wa_phone, contact_name, client_party_id').eq('id', id).maybeSingle();
      if (!c) return reply(404, { error: 'השיחה לא נמצאה' });
      const [{ data: msgs }, party] = await Promise.all([
        caller.from('messages').select('direction, body, created_at').eq('conversation_id', id).order('created_at', { ascending: false }).limit(40),
        c.client_party_id ? caller.from('parties').select('display_name').eq('id', c.client_party_id).maybeSingle() : Promise.resolve({ data: null }),
      ]);
      const name = party.data?.display_name ?? c.contact_name ?? c.wa_phone;
      source = `שיחת וואטסאפ עם ${name}. ההודעות האחרונות, מהישנה לחדשה (לקוח = הלקוח, משרד = אנחנו):\n${(msgs ?? []).reverse().map((m) => `- [${when(m.created_at)}] ${m.direction === 'in' ? 'לקוח' : 'משרד'}: ${clip(m.body ?? '(קובץ)', 600)}`).join('\n')}`;
    } else if (b.source === 'note') {
      const { data: n } = await caller.from('entity_notes').select('body, entity_type, created_at').eq('id', id).maybeSingle();
      if (!n) return reply(404, { error: 'הפתק לא נמצא' });
      source = `פתק על ${n.entity_type === 'property' ? 'דירה' : 'לקוח'}${b.label ? ` (${clip(b.label, 200)})` : ''}, נכתב ${when(n.created_at)}:\n${clip(n.body, 5000)}`;
    } else if (b.source === 'text') {
      source = `מה שהעובד כתב:\n${clip(b.text, 5000)}`;
    } else return reply(400, { error: 'unknown source' });
    if (b.label && b.source !== 'note') source = `(${clip(b.label, 200)})\n${source}`;

    const res = await new Anthropic().beta.messages.create({
      model: MODEL, max_tokens: 1200,
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      output_config: { effort: 'low', format: { type: 'json_schema', schema: PROPOSE } },
      system: `You help one employee of See the Future (an office managing apartments abroad for Israeli owners) add one line to their personal agenda (a to-do checklist), from the material in <source>. Now: ${nowTxt}. Write in Hebrew. title: what the employee should do next, as a short action (up to ~10 words, starting with a verb, naming the client or apartment when known). details: one or two short lines of what they need to know to do it (null if nothing). due_at: when it must happen, as ISO 8601 with the Israel offset (e.g. 2026-12-21T14:30:00+02:00), only when the material gives a date or hour (a meeting, a call at an hour, "by Thursday"); resolve relative days from now; null otherwise. fixed_time: true when it is an appointment (a meeting, a management meeting, a call, a visit, a Zoom): then due_at is the hour it STARTS, never the hour it must end by; false only for a task with a deadline ("by", "until", "עד") or no date. estimate_minutes: a realistic estimate of how long the action takes (a meeting: its length). priority: high when a client waits or money or a deadline today is involved; low when it can wait; else medium. question: when something the employee must decide is missing (e.g. a meeting with no hour), one short Hebrew question to ask them; else null. Do not invent facts.`,
      messages: [{ role: 'user', content: `<source>\n${source}\n</source>` }],
      // deno-lint-ignore no-explicit-any
    } as any);
    await logCall('agenda_propose', res, me.user.id, /^[0-9a-f-]{36}$/.test(id) ? id : null);
    if (res.stop_reason === 'refusal') return reply(422, { error: 'ה-AI לא הציע שורה' });
    // deno-lint-ignore no-explicit-any
    const t = res.content.find((x: any) => x.type === 'text') as { text: string } | undefined;
    const out = JSON.parse(t?.text ?? '{}');
    if (out.due_at && isNaN(Date.parse(out.due_at))) out.due_at = null;
    if (!out.due_at) out.fixed_time = false;
    return reply(200, out);
  } catch (e) { return reply(500, { error: (e as Error).message }); }
});

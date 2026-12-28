// The team bot (decisions 309, 311), run by whatsapp-webhook for each new message from a number
// in app.team_bot_members, after the webhook has answered Meta. A fixed menu, no AI: the message
// becomes a line in app.team_log, waiting for its apartment, and the bot asks which one with a
// ready list (the apartments this person wrote about lately, by city, the manager's apartments,
// a typed search), or takes an apartment code ("B17 …") at once. "היסטוריה" sends a client's lines
// of the last week or month, as written. It looks up only what the member's employee may read:
// every such apartment comes in one call (app.team_bot_properties), kept a few minutes while
// the function stays awake. Its messages go out through the connected number (inside WhatsApp's
// 24 hours, since the member has just written) and are kept in the inbox with origin 'bot'.

import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { FLOW_JSON, type Item, apartments, publicKeyPem, recent as recentItems, search } from './flow-logic.ts';
import {
  type Apartment, type Client, type Outgoing, apartmentTitle, askPeriod, asText, chooseApartment, chooseCity, chooseCityClient, chooseClient,
  firstMenu, history, idsOf, isCancel, isHistory, mediaName, payload, pickLink, placeOf, saved, splitCode,
} from './bot-logic.ts';

export type BotCall = { message_id: string; phone: string; reply_id: string | null; received_at: string; sent_at: string };
type State = {
  phone: string; step: string; pending: string[]; options: Record<string, any>;
  last_party_id: string | null; last_property_id: string | null; last_at: string | null; timing?: unknown;
  pick_token?: string | null; pick_expires?: string | null; updated_at?: string;
};
type Member = { phone: string; name: string; user_id: string | null; party_id: string | null };

const env = (k: string) => Deno.env.get(k) ?? '';
const GRAPH = () => env('WA_API_BASE') || `https://graph.facebook.com/${env('WA_GRAPH_VERSION') || 'v27.0'}`;
const APP = () => (env('APP_URL') || 'https://seethefuture-office.pages.dev').replace(/\/$/, '');
const KEEP_MS = 3 * 60 * 1000;
const PICK_MS = 30 * 60 * 1000;
// A menu left open longer than this is forgotten: the next message opens a fresh one.
const OPEN_MS = 10 * 60 * 1000;
const MEDIA_MAX = 6;   // pictures sent after a history, at most

// Kept while the function is awake.
let sender: { pid: string; key: string; at: number } | null = null;
const apartmentsCache = new Map<string, { at: number; list: Apartment[] }>();

export async function runBot(admin: SupabaseClient<any, any, any>, call: BotCall) {
  const phone = `+${String(call.phone ?? '').replace(/\D/g, '')}`;
  const [{ data: member }, { data: msg }, { data: st0 }] = await Promise.all([
    admin.from('team_bot_members').select('phone, name, user_id, party_id').eq('phone', phone).eq('active', true).maybeSingle(),
    admin.from('messages').select('id, conversation_id, body, kind, media_path, created_at').eq('id', call.message_id).maybeSingle(),
    admin.from('team_bot_state').select('*').eq('phone', phone).maybeSingle(),
  ]);
  if (!member || !msg) return;
  const timing: Record<string, string> = { message: msg.created_at, received: call.received_at, webhook_answered: call.sent_at, bot_start: new Date().toISOString() };
  try {
    await step(admin, member as Member, msg, call.reply_id, st0 as State | null, timing);
  } catch (e) {
    console.error('team-bot', (e as Error).message);
    try { await send(admin, member as Member, msg.conversation_id, { kind: 'text', text: 'משהו השתבש אצל הבוט. ההודעה נשמרה בהודעות הצוות וממתינה לשיוך במערכת.' }, timing); } catch { /* nothing more to do */ }
  }
}

async function send(admin: SupabaseClient<any, any, any>, member: Member, conversation: string, o: Outgoing, timing: Record<string, string>) {
  if (!sender || Date.now() - sender.at > KEEP_MS) {
    const [{ data: acct }, { data: sec }] = await Promise.all([
      admin.from('whatsapp_account').select('phone_number_id').eq('id', 1).maybeSingle(),
      admin.from('whatsapp_secret').select('token').eq('id', 1).maybeSingle(),
    ]);
    const key = env('WA_API_KEY') || sec?.token;
    if (!acct?.phone_number_id || !key) throw new Error('whatsapp not connected');
    sender = { pid: acct.phone_number_id, key, at: Date.now() };
  }
  timing.send_start = new Date().toISOString();
  const r = await fetch(`${GRAPH()}/${sender.pid}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${sender.key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload(member.phone.replace(/\D/g, ''), o)),
  });
  const j = await r.json().catch(() => ({}));
  timing.sent = new Date().toISOString();
  if (!r.ok) throw new Error(`send: ${j.error?.code ?? r.status} ${j.error?.message ?? ''}`);
  const now = timing.sent;
  await Promise.all([
    admin.from('messages').insert({
      conversation_id: conversation, direction: 'out', body: asText(o), kind: o.kind === 'text' ? 'text' : 'interactive', origin: 'bot',
      status: 'sent', wa_message_id: j.messages?.[0]?.id ?? null, wa_timestamp: now, created_at: now,
    }),
    admin.from('conversations').update({ last_message_at: now }).eq('id', conversation),
  ]);
}

async function step(admin: SupabaseClient<any, any, any>, member: Member, msg: any, replyId: string | null, st0: State | null, timing: Record<string, string>) {
  const conv = msg.conversation_id as string;
  const st: State = st0 ?? { phone: member.phone, step: 'idle', pending: [], options: {}, last_party_id: null, last_property_id: null, last_at: null };
  const save = async (patch: Partial<State>) => {
    Object.assign(st, patch);
    await admin.from('team_bot_state').upsert({ ...st, timing, updated_at: new Date().toISOString() });
  };
  const say = (o: Outgoing) => send(admin, member, conv, o, timing);
  if (!member.user_id) return say({ kind: 'text', text: 'המספר הזה עוד לא משויך למשתמש במערכת. מנהל המערכת משייך אותו בהודעות הצוות.' });

  // Every apartment the employee may read, in one call.
  const all = async (): Promise<Apartment[]> => {
    const c = apartmentsCache.get(member.user_id!);
    if (c && Date.now() - c.at < KEEP_MS) return c.list;
    const { data, error } = await admin.rpc('team_bot_properties', { p_user: member.user_id, p_party: null, p_manager: null, p_code: null });
    if (error) throw error;
    apartmentsCache.set(member.user_id!, { at: Date.now(), list: (data ?? []) as Apartment[] });
    return (data ?? []) as Apartment[];
  };
  // A client's apartments (any share, not only the largest) or a manager's.
  const some = async (f: { party?: string | null; manager?: string | null }): Promise<Apartment[]> => {
    const { data, error } = await admin.rpc('team_bot_properties', { p_user: member.user_id, p_party: f.party ?? null, p_manager: f.manager ?? null, p_code: null });
    if (error) throw error;
    return (data ?? []) as Apartment[];
  };
  const byId = async (id: string | null) => (id ? (await all()).find((a) => a.property_id === id) ?? null : null);

  // A menu: sent, and only its choices are taken back.
  const menu = async (o: Outgoing, stepName: string, extra: Record<string, any> = {}) => {
    await say(o);
    await save({ step: stepName, options: { ...st.options, ...extra, ids: idsOf(o) } });
  };
  const first = async () => {
    const { data: mine } = await admin.from('team_log').select('property_id').eq('author_phone', member.phone).not('property_id', 'is', null)
      .order('created_at', { ascending: false }).limit(60);
    const list = await all();
    const recent = [...new Set((mine ?? []).map((l: any) => l.property_id as string))].map((id) => list.find((a) => a.property_id === id)).filter(Boolean) as Apartment[];
    st.options = {};
    // The search window's link (decision 312): kept while it is valid, so every button opens the same one.
    if (!st.pick_token || !st.pick_expires || new Date(st.pick_expires).getTime() < Date.now() + 5 * 60 * 1000) {
      const bytes = crypto.getRandomValues(new Uint8Array(24));
      st.pick_token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      st.pick_expires = new Date(Date.now() + PICK_MS).toISOString();
    }
    if (env('TEAM_FLOW_ID')) await say(flowMessage(st.pick_token!, await intro(admin, st.pending)));
    else await say(pickLink(`${APP()}/pick?t=${st.pick_token}`));
    return menu(firstMenu(recent, !!member.party_id), 'ask');
  };

  // The chosen apartment (or general, for the client): every waiting line gets it.
  const assign = async (party: string, property: Apartment | null, generalCountry: string | null, partyName?: string) => {
    const ids = st.pending;
    const name = partyName ?? property?.party_name ?? st.options.client_name ?? 'הלקוח';
    await Promise.all([
      ids.length ? admin.from('team_log').update({
        party_id: party, property_id: property?.property_id ?? null, country_code: property?.country_code ?? generalCountry, assigned_at: new Date().toISOString(),
      }).in('id', ids) : Promise.resolve(),
      say(ids.length ? saved(name, property ? apartmentTitle(property) : 'כללי ללקוח', ids.length) : { kind: 'text', text: 'אין הודעה שממתינה לשיוך.' }),
    ]);
    await save({ step: 'idle', pending: [], options: {}, last_party_id: party, last_property_id: property?.property_id ?? null, last_at: new Date().toISOString() });
  };

  const showClient = async (party: string, name: string) => {
    if (st.options.mode === 'history') return menu(askPeriod(name), 'history_period', { client: party, client_name: name });
    const list = await some({ party });
    if (list.length === 1) return assign(party, list[0], null, name);
    return menu(chooseApartment(list, `איזו דירה של ${name}?`, { party_id: party }), 'pick_apartment', { client: party, client_name: name, client_country: list[0]?.country_code ?? null });
  };

  const sendHistory = async (party: string, name: string, days: number) => {
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const [list, { data }] = await Promise.all([
      some({ party }),
      admin.from('team_log').select('created_at, author_name, body, media_kind, media_path, property_id').eq('party_id', party).gte('created_at', since).order('created_at').limit(200),
    ]);
    const labels = new Map(list.map((a) => [a.property_id, a]));
    const lines = (data ?? []).filter((l: any) => !l.property_id || labels.has(l.property_id))
      .map((l: any) => ({ ...l, short_code: labels.get(l.property_id)?.short_code ?? null, label: labels.get(l.property_id)?.label ?? null }));
    // The pictures and files themselves follow the text, the latest MEDIA_MAX, each with its line's number.
    const withMedia = lines.filter((l: any) => l.media_path).slice(-MEDIA_MAX);
    withMedia.forEach((l: any, i: number) => { l.media_no = i + 1; });
    await say(history(name, days, lines, `${APP()}/team-log?client=${party}`));
    for (const l of withMedia as any[]) {
      const { data: signed } = await admin.storage.from('whatsapp').createSignedUrl(l.media_path, 3600);
      if (!signed?.signedUrl) continue;
      const media = (['image', 'video', 'audio'].includes(l.media_kind) ? l.media_kind : 'document') as 'image' | 'video' | 'audio' | 'document';
      await say({ kind: 'media', media, url: signed.signedUrl, caption: `${mediaName(l.media_kind)} ${l.media_no} · ${l.author_name} · ${placeOf(l)}${l.body ? `\n${l.body.slice(0, 200)}` : ''}` }).catch((e) => console.error('team-bot media', (e as Error).message));
    }
    await save({ step: 'idle', options: {}, last_party_id: party, last_at: new Date().toISOString() });
  };

  // A tapped choice.
  if (replyId) {
    if (!(st.options.ids ?? []).includes(replyId)) return say({ kind: 'text', text: 'הבחירה הזו כבר לא בתוקף. אפשר לכתוב שוב.' });
    if (replyId === 'cancel') { await save({ step: 'idle', options: {}, pending: [] }); return say({ kind: 'text', text: 'בוטל. ההודעה נשארת בהודעות הצוות, ממתינה לשיוך.' }); }
    if (replyId === 'mine') {
      const list = await some({ manager: member.party_id });
      if (!list.length) return say({ kind: 'text', text: 'לא נמצאו דירות שאתה מנהל. אפשר לבחור "לפי עיר".' });
      return menu(chooseApartment(list, 'הדירות שלך:'), 'pick_apartment', { mine: true });
    }
    if (replyId === 'city') return menu(chooseCity(await all()), 'pick_city');
    if (replyId === 'search') { await save({ step: 'search', options: { mode: st.options.mode } }); return say({ kind: 'text', text: 'הקלד חלק משם הלקוח' }); }
    if (replyId.startsWith('city:')) {
      const city = replyId.slice(5);
      if (st.options.mine || st.options.client) {
        const list = (await some(st.options.client ? { party: st.options.client } : { manager: member.party_id })).filter((a) => a.city === city);
        return menu(chooseApartment(list, `${city}:`, st.options.client ? { party_id: st.options.client } : undefined), 'pick_apartment');
      }
      return menu(chooseCityClient(city, await all()), 'pick_client', { city });
    }
    if (replyId.startsWith('cg:')) {
      const [, g, ...rest] = replyId.split(':');
      return menu(chooseCityClient(rest.join(':'), await all(), Number(g)), 'pick_client');
    }
    if (replyId.startsWith('c:')) {
      const party = replyId.slice(2);
      const known = (await all()).find((a) => a.party_id === party)?.party_name;
      if (known) return showClient(party, known);
      const { data: found } = await admin.rpc('team_bot_clients', { p_user: member.user_id, p_q: st.options.q ?? '' });
      return showClient(party, ((found ?? []) as Client[]).find((x) => x.party_id === party)?.name ?? 'הלקוח');
    }
    if (replyId.startsWith('p:')) {
      const id = replyId.slice(2);
      const a = (await byId(id)) ?? (st.options.client ? (await some({ party: st.options.client })).find((x) => x.property_id === id) ?? null : null);
      if (!a) return say({ kind: 'text', text: 'הדירה הזו לא נמצאה. אפשר לשייך במערכת, בהודעות הצוות.' });
      const party = st.options.client ?? a.party_id;
      if (!party) return say({ kind: 'text', text: 'לדירה הזו אין בעלים במערכת. אפשר לשייך אותה במערכת, בהודעות הצוות.' });
      return assign(party, a, null, st.options.client_name ?? a.party_name ?? undefined);
    }
    if (replyId.startsWith('g:')) return assign(replyId.slice(2), null, st.options.client_country ?? null);
    if (replyId === 'h:7' || replyId === 'h:30') return sendHistory(st.options.client, st.options.client_name ?? 'הלקוח', replyId === 'h:7' ? 7 : 30);
    if (replyId === 'hc') { await save({ step: 'search', options: { mode: 'history' } }); return say({ kind: 'text', text: 'על איזה לקוח? הקלד חלק מהשם' }); }
    return;
  }

  const text = String(msg.body ?? '').trim();
  const isText = msg.kind === 'text';

  if (isText && isCancel(text)) { await save({ step: 'idle', options: {}, pending: [] }); return say({ kind: 'text', text: 'בוטל. מה שנכתב נשאר בהודעות הצוות, ממתין לשיוך.' }); }

  // Typed letters of a client's name.
  if (isText && st.step === 'search') {
    const { data: found } = await admin.rpc('team_bot_clients', { p_user: member.user_id, p_q: text });
    const list = (found ?? []) as Client[];
    if (list.length === 1) return showClient(list[0].party_id, list[0].name);
    const o = chooseClient(list, text);
    if (o.kind === 'text') return say(o);
    return menu(o, 'pick_client', { q: text });
  }

  // History of a client.
  if (isText && isHistory(text)) {
    const last = st.last_party_id ? (await all()).find((a) => a.party_id === st.last_party_id)?.party_name : null;
    if (st.last_party_id) return menu(askPeriod(last ?? 'הלקוח'), 'history_period', { mode: 'history', client: st.last_party_id, client_name: last ?? 'הלקוח' });
    await save({ step: 'search', options: { mode: 'history' } });
    return say({ kind: 'text', text: 'על איזה לקוח? הקלד חלק מהשם' });
  }

  // An apartment code first: saved at once (with anything that was waiting).
  const code = isText ? splitCode(text) : null;
  if (code) {
    const a = (await all()).find((x) => x.short_code === code.code);
    if (a?.party_id) {
      if (code.rest) {
        const { data: line } = await admin.from('team_log').insert({ source: 'whatsapp', author_user_id: member.user_id, author_phone: member.phone, author_name: member.name, body: code.rest, message_id: msg.id }).select('id').single();
        st.pending = [...st.pending, line!.id];
      }
      return assign(a.party_id, a, null);
    }
  }

  // Anything else is a new line, waiting for its apartment.
  const { data: line, error } = await admin.from('team_log').insert({
    source: 'whatsapp', author_user_id: member.user_id, author_phone: member.phone, author_name: member.name,
    body: text || (msg.media_path ? null : `[${msg.kind}]`), media_path: msg.media_path ?? null, media_kind: isText ? null : msg.kind, message_id: msg.id,
  }).select('id').single();
  if (error) throw error;
  const fresh = !!st.updated_at && Date.now() - Date.parse(st.updated_at) < OPEN_MS;
  const waiting = st.step !== 'idle' && st.pending.length > 0 && fresh;
  // An old open menu: its lines stay in the team log, waiting for an apartment there; this message starts anew.
  if (!fresh) st.pending = [];
  st.pending = [...st.pending, line.id];
  if (waiting) return save({});   // the menu is already open: this joins the same choice
  return first();
}

// ---------------------------------------------------------------------------
// The search window (decision 312): GET the lines waiting and the clients with their apartments,
// POST the choice. Only with a valid personal link; nothing else is read or written.
// ---------------------------------------------------------------------------
type Pair = { party_id: string; party_name: string; property_id: string; short_code: string | null; label: string; city: string; country_code: string };

async function byToken(admin: SupabaseClient<any, any, any>, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const { data: st } = await admin.from('team_bot_state').select('*').eq('pick_token', token).gt('pick_expires', new Date().toISOString()).maybeSingle();
  if (!st) return null;
  const { data: member } = await admin.from('team_bot_members').select('phone, name, user_id, party_id').eq('phone', st.phone).eq('active', true).maybeSingle();
  return member?.user_id ? { st: st as State, member: member as Member } : null;
}

export async function pickGet(admin: SupabaseClient<any, any, any>, token: string): Promise<{ status: number; body: unknown }> {
  const found = await byToken(admin, token);
  if (!found) return { status: 410, body: { error: 'expired' } };
  const { st, member } = found;
  const [{ data: lines }, { data: pairs }, { data: mine }] = await Promise.all([
    st.pending.length ? admin.from('team_log').select('id, created_at, body, media_kind').in('id', st.pending).is('assigned_at', null).order('created_at') : Promise.resolve({ data: [] }),
    admin.rpc('team_bot_pairs', { p_user: member.user_id }),
    admin.from('team_log').select('property_id').eq('author_phone', member.phone).not('property_id', 'is', null).order('created_at', { ascending: false }).limit(60),
  ]);
  return { status: 200, body: {
    name: member.name, lines: lines ?? [], pairs: (pairs ?? []) as Pair[],
    recent: [...new Set((mine ?? []).map((l: any) => l.property_id as string))].slice(0, 6),
  } };
}

export async function pickPost(admin: SupabaseClient<any, any, any>, token: string, choice: { party_id?: string; property_id?: string | null }, later?: (p: Promise<unknown>) => void): Promise<{ status: number; body: any }> {
  const found = await byToken(admin, token);
  if (!found) return { status: 410, body: { error: 'expired' } };
  const { st, member } = found;
  const { data: pairs } = await admin.rpc('team_bot_pairs', { p_user: member.user_id });
  const mine = ((pairs ?? []) as Pair[]).filter((p) => p.party_id === choice.party_id);
  const apt = choice.property_id ? mine.find((p) => p.property_id === choice.property_id) : null;
  if (!mine.length || (choice.property_id && !apt)) return { status: 400, body: { error: 'not allowed' } };
  const ids = st.pending;
  if (!ids.length) return { status: 200, body: { ok: true, count: 0 } };
  const now = new Date().toISOString();
  await admin.from('team_log').update({ party_id: choice.party_id, property_id: apt?.property_id ?? null, country_code: apt?.country_code ?? mine[0].country_code, assigned_at: now }).in('id', ids).is('assigned_at', null);
  await admin.from('team_bot_state').update({ step: 'idle', pending: [], options: {}, last_party_id: choice.party_id, last_property_id: apt?.property_id ?? null, last_at: now, pick_token: null, pick_expires: null, updated_at: now }).eq('phone', member.phone);
  const where = apt ? (apt.short_code ? `${apt.short_code} · ${apt.label}` : apt.label) : 'כללי ללקוח';
  const confirm = (async () => {
    const { data: conv } = await admin.from('conversations').select('id').eq('wa_phone', member.phone).maybeSingle();
    if (conv) await send(admin, member, conv.id, saved(mine[0].party_name, where, ids.length), {});
  })().catch((e) => console.error('team-bot pick', (e as Error).message));
  if (later) later(confirm); else await confirm;
  return { status: 200, body: { ok: true, count: ids.length, client: mine[0].party_name, where } };
}

// ---------------------------------------------------------------------------
// The WhatsApp form (decision 313): the same choice as the search window, on WhatsApp's own screens.
// The form's token is the member's personal link token (pick_token), so it expires the same way.
// ---------------------------------------------------------------------------
async function intro(admin: SupabaseClient<any, any, any>, pending: string[]): Promise<string> {
  if (!pending.length) return 'אין הודעה שממתינה לשיוך.';
  const { data } = await admin.from('team_log').select('body, media_kind').in('id', pending).is('assigned_at', null).order('created_at');
  const lines = (data ?? []) as { body: string | null; media_kind: string | null }[];
  const first = lines[0] ? (lines[0].body ?? `[${lines[0].media_kind ?? 'קובץ'}]`) : '';
  const quote = `"${first.length > 120 ? `${first.slice(0, 119)}…` : first}"`;
  return lines.length > 1 ? `${lines.length} הודעות ממתינות, הראשונה: ${quote}` : `ממתינה: ${quote}`;
}

function flowMessage(token: string, introText: string): Outgoing {
  return { kind: 'flow', text: 'על איזו דירה לשמור? לחץ על "חיפוש לקוח".\n\nבלי לחכות בכלל: קוד דירה ואחריו הטקסט, למשל B17 נשבר הדוד', button: 'חיפוש לקוח',
    flow_id: env('TEAM_FLOW_ID'), token, mode: env('TEAM_FLOW_MODE') === 'draft' ? 'draft' : 'published', data: { intro: introText } };
}

type FlowReq = { action?: string; screen?: string; data?: Record<string, any>; flow_token?: string };

/** One request from the form (already decrypted): the next screen, or SUCCESS once the lines are filed. */
export async function flowAnswer(admin: SupabaseClient<any, any, any>, r: FlowReq, later: (p: Promise<unknown>) => void): Promise<unknown> {
  if (r.action === 'ping') return { data: { status: 'active' } };
  if (r.data?.error) return { data: { acknowledged: true } };   // the client tells us of an error: nothing to do
  const token = r.flow_token ?? '';
  const found = await byToken(admin, token);
  // On the first screen an error shows there; later screens can't go back to it, so the form closes
  // and the reason comes in the chat.
  const fail = (msg: string, m?: Member) => {
    if (!r.screen || r.screen === 'SEARCH') return { screen: 'SEARCH', data: { intro: msg, error_message: msg } };
    if (m) later((async () => {
      const { data: conv } = await admin.from('conversations').select('id').eq('wa_phone', m.phone).maybeSingle();
      if (conv) await send(admin, m, conv.id, { kind: 'text', text: msg }, {});
    })().catch((e) => console.error('team-bot flow', (e as Error).message)));
    return { screen: 'SUCCESS', data: { extension_message_response: { params: { flow_token: token, error: msg } } } };
  };
  if (!found) return fail('הקישור פג. שלח לבוט הודעה חדשה.');
  const { st, member } = found;
  if (r.action === 'INIT' || r.action === 'BACK') return { screen: 'SEARCH', data: { intro: await intro(admin, st.pending) } };
  const [{ data: pairsData }, { data: mine }] = await Promise.all([
    admin.rpc('team_bot_pairs', { p_user: member.user_id }),
    admin.from('team_log').select('property_id').eq('author_phone', member.phone).not('property_id', 'is', null).order('created_at', { ascending: false }).limit(60),
  ]);
  const pairs = (pairsData ?? []) as Pair[];
  const save = async (party: string, property: string | null) => {
    const res = await pickPost(admin, token, { party_id: party, property_id: property }, later);
    if (res.status !== 200) return fail(res.status === 410 ? 'הקישור פג. שלח לבוט הודעה חדשה.' : 'הבחירה לא אפשרית.', member);
    return { screen: 'SUCCESS', data: { extension_message_response: { params: { flow_token: token, saved: `${res.body.client ?? ''} ${res.body.where ?? ''}`.trim() } } } };
  };
  const toApts = (party: string) => {
    const name = pairs.find((p) => p.party_id === party)?.party_name ?? 'הלקוח';
    return { screen: 'APTS', data: { client: name, party, items: apartments(pairs, party) } };
  };
  const results = (heading: string, items: Item[]) => ({ screen: 'RESULTS', data: { heading, items } });
  const step = String(r.data?.step ?? '');
  if (step === 'search') {
    const q = String(r.data?.q ?? '').trim();
    if (!q) {
      const items = recentItems(pairs, (mine ?? []).map((l: any) => l.property_id as string));
      return items.length ? results('הדירות האחרונות שלך', items) : { screen: 'SEARCH', data: { intro: await intro(admin, st.pending), error_message: 'הקלד חלק משם הלקוח' } };
    }
    const found2 = search(pairs, q);
    if (found2.code) return save(found2.code.party_id, found2.code.property_id);
    if (!found2.items.length) return { screen: 'SEARCH', data: { intro: await intro(admin, st.pending), error_message: `לא נמצא "${q.slice(0, 20)}"` } };
    if (found2.items.length === 1 && found2.items[0].id.startsWith('c:')) return toApts(found2.items[0].id.slice(2));
    return results(found2.more ? 'יש עוד: הקלד יותר כדי לצמצם' : `נמצאו ${found2.items.length}`, found2.items);
  }
  const pick = String(r.data?.pick ?? r.data?.apt ?? '');
  if (pick.startsWith('c:')) return toApts(pick.slice(2));
  if (pick.startsWith('a:')) {
    const p = pairs.find((x) => x.property_id === pick.slice(2));
    return p ? save(p.party_id, p.property_id) : fail('הדירה לא נמצאה.', member);
  }
  if (pick === 'general' && r.data?.party) return save(String(r.data.party), null);
  return fail('משהו השתבש. שלח לבוט הודעה חדשה.', member);
}

/** Sets the form up at Meta, once: our public key, then the form (a draft) and its screens. */
export async function flowSetup(admin: SupabaseClient<any, any, any>, endpoint: string, opts: { flowId?: string; publish?: boolean }): Promise<unknown> {
  const [{ data: acct }, { data: sec }] = await Promise.all([
    admin.from('whatsapp_account').select('waba_id, phone_number_id').eq('id', 1).maybeSingle(),
    admin.from('whatsapp_secret').select('token').eq('id', 1).maybeSingle(),
  ]);
  const key = env('WA_API_KEY') || sec?.token;
  const pem = env('FLOW_PRIVATE_KEY');
  if (!acct?.waba_id || !acct.phone_number_id || !key || !pem) return { error: 'missing', waba: !!acct?.waba_id, pid: !!acct?.phone_number_id, key: !!key, pem: !!pem };
  const auth = { Authorization: `Bearer ${key}` };
  const call = async (path: string, init: RequestInit) => {
    const res = await fetch(`${GRAPH()}/${path}`, { ...init, headers: { ...auth, ...(init.headers ?? {}) } });
    return { status: res.status, body: await res.json().catch(async () => (await res.text()).slice(0, 500)) };
  };
  const out: Record<string, unknown> = {};
  out.key = await call(`${acct.phone_number_id}/whatsapp_business_encryption`, { method: 'POST', body: new URLSearchParams({ business_public_key: await publicKeyPem(pem) }) });
  let flowId = opts.flowId;
  if (!flowId) {
    const made = await call(`${acct.waba_id}/flows`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'team-bot-pick', categories: ['OTHER'], endpoint_uri: endpoint }) });
    out.create = made;
    flowId = (made.body as any)?.id;
  } else {
    out.update = await call(flowId, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint_uri: endpoint }) });
  }
  if (!flowId) return out;
  const form = new FormData();
  form.append('name', 'flow.json');
  form.append('asset_type', 'FLOW_JSON');
  form.append('file', new Blob([JSON.stringify(FLOW_JSON)], { type: 'application/json' }), 'flow.json');
  out.assets = await call(`${flowId}/assets`, { method: 'POST', body: form });
  if (opts.publish) out.publish = await call(`${flowId}/publish`, { method: 'POST' });
  out.flow_id = flowId;
  return out;
}

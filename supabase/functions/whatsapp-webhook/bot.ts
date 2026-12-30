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
  type Apartment, type Client, type Outgoing, apartmentTitle, askPeriod, codeName, asText, chooseApartment, chooseCity, chooseCityClient, chooseClient,
  firstMenu, foundPage, foundText, history, HISTORY_MAX, matchApartments, idsOf, inConversation, continueOf, withHistory, isMenu, isRecent, notice, noticeTemplate, isCancel, isHistory, payload, pickLink, pinMenu,
  privateAuthor, privateNotice, privateOf, type Recent, recentList, saved, searchOf, splitCode,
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
// "המשך שיחה" (decision 329): what is written goes on the chosen conversation while the member keeps
// writing; after this long without a word, the next message asks again.
const CONT_MS = 2 * 3600 * 1000;
// The members a private line can go to, by name ("פרטי יוסי …"); the pinned menu has a link for each.
const PRIVATE_TO = () => (env('TEAM_PRIVATE_TO') || 'יוסי').split(',').map((x) => x.trim()).filter(Boolean);

// Kept while the function is awake.
let sender: { pid: string; key: string; at: number } | null = null;
let namesCache: { at: number; map: Map<string, string> } | null = null;
const apartmentsCache = new Map<string, { at: number; list: Apartment[] }>();

// Speech to text through OpenAI (decision 336), only when OPENAI_API_KEY is set. A failure leaves
// the recording as it was. Trailing dots and commas go, so "חיפוש נימני." reads as typed.
async function transcribe(admin: SupabaseClient<any, any, any>, path: string): Promise<string | null> {
  const key = env('OPENAI_API_KEY');
  if (!key) return null;
  try {
    const { data: file } = await admin.storage.from('whatsapp').download(path);
    if (!file) return null;
    const form = new FormData();
    form.append('file', file, path.split('/').pop() || 'voice.ogg');
    form.append('model', env('TRANSCRIBE_MODEL') || 'gpt-4o-mini-transcribe');
    form.append('language', 'he');
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form });
    if (!res.ok) { console.error('team-bot transcribe', res.status, (await res.text()).slice(0, 200)); return null; }
    const t = String(((await res.json()) as { text?: string }).text ?? '').trim().replace(/[.,!?…]+$/u, '').trim();
    return t || null;
  } catch (e) {
    console.error('team-bot transcribe', (e as Error).message);
    return null;
  }
}

export async function runBot(admin: SupabaseClient<any, any, any>, call: BotCall) {
  const phone = `+${String(call.phone ?? '').replace(/\D/g, '')}`;
  const [{ data: member }, { data: msg }, { data: st0 }] = await Promise.all([
    admin.from('team_bot_members').select('phone, name, user_id, party_id').eq('phone', phone).eq('active', true).maybeSingle(),
    admin.from('messages').select('id, conversation_id, body, kind, media_path, created_at, reply_to, wa_message_id').eq('id', call.message_id).maybeSingle(),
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

async function send(admin: SupabaseClient<any, any, any>, member: Member, conversation: string, o: Outgoing, timing: Record<string, string>): Promise<string | null> {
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
  if (o.kind === 'reaction') return null;
  await Promise.all([
    admin.from('messages').insert({
      conversation_id: conversation, direction: 'out', body: asText(o), kind: o.kind === 'text' ? 'text' : 'interactive', origin: 'bot',
      status: 'sent', wa_message_id: j.messages?.[0]?.id ?? null, wa_timestamp: now, created_at: now,
    }),
    admin.from('conversations').update({ last_message_at: now }).eq('id', conversation),
  ]);
  return j.messages?.[0]?.id ?? null;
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
  // Building and project names of every apartment, for the search words (decision 334).
  const placeNames = async (): Promise<Map<string, string>> => {
    if (namesCache && Date.now() - namesCache.at < KEEP_MS) return namesCache.map;
    const map = new Map<string, string>();
    const { data } = await admin.from('properties').select('id, buildings(name, address, projects(name))').limit(5000);
    for (const p of (data ?? []) as any[]) map.set(p.id, `${p.buildings?.name ?? ''} ${p.buildings?.address ?? ''} ${p.buildings?.projects?.name ?? ''}`);
    namesCache = { at: Date.now(), map };
    return map;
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
    // A conversation chosen from the pinned menu (search or recent, decision 329), or with nothing waiting: the member is now in it.
    if (st.options.mode === 'go' || !ids.length) return enter(party, property, property?.country_code ?? generalCountry, name);
    const [, wamid] = await Promise.all([
      ids.length ? admin.from('team_log').update({
        party_id: party, property_id: property?.property_id ?? null, country_code: property?.country_code ?? generalCountry, assigned_at: new Date().toISOString(),
      }).in('id', ids) : Promise.resolve(),
      say(ids.length ? saved(name, property ? apartmentTitle(property) : 'כללי ללקוח', ids.length) : { kind: 'text', text: 'אין הודעה שממתינה לשיוך.' }),
    ]);
    // A swipe-reply to "נשמר על …" goes on the same apartment (decision 333).
    if (wamid && ids.length) await admin.from('team_bot_notices').insert({ wa_message_id: wamid, log_id: ids[0], phone: member.phone });
    await save({ step: 'idle', pending: [], options: {}, last_party_id: party, last_property_id: property?.property_id ?? null, last_at: new Date().toISOString() });
    if (ids.length) await notify(admin, ids);
  };

  // Into a conversation: what waits is saved there, and what comes next goes there too.
  const enter = async (party: string, property: Apartment | null, country: string | null, name: string) => {
    const ids = st.pending;
    const place = property ? apartmentTitle(property) : 'כללי ללקוח';
    if (ids.length) await admin.from('team_log').update({ party_id: party, property_id: property?.property_id ?? null, country_code: country, assigned_at: new Date().toISOString() }).in('id', ids);
    // With the history of the client a tap away (decision 329).
    const o = withHistory(inConversation(name, place, ids.length));
    await say(o);
    await save({ step: 'cont', pending: [], options: { cont: { party, property: property?.property_id ?? null, country, name, place }, client: party, client_name: name, ids: idsOf(o) },
      last_party_id: party, last_property_id: property?.property_id ?? null, last_at: new Date().toISOString() });
    if (ids.length) await notify(admin, ids);
  };
  const enterById = async (party: string, propertyId: string | null) => {
    const list = await all();
    if (propertyId) {
      const a = list.find((x) => x.property_id === propertyId) ?? (await some({ party })).find((x) => x.property_id === propertyId);
      if (!a) return say({ kind: 'text', text: 'השיחה הזו לא נמצאה, או שאין לך הרשאה אליה.' });
      return enter(party, a, a.country_code, a.party_id === party ? (a.party_name ?? 'הלקוח') : ((await some({ party }))[0]?.party_name ?? 'הלקוח'));
    }
    const mine = (await some({ party }));
    if (!mine.length) return say({ kind: 'text', text: 'השיחה הזו לא נמצאה, או שאין לך הרשאה אליה.' });
    return enter(party, null, mine[0].country_code, mine[0].party_name ?? 'הלקוח');
  };
  // The 10 conversations with the latest lines, among those the member may see.
  const recentConversations = async (): Promise<Recent[]> => {
    const [list, { data }] = await Promise.all([
      all(),
      admin.from('team_log').select('party_id, property_id, created_at').not('party_id', 'is', null).not('assigned_at', 'is', null).order('created_at', { ascending: false }).limit(500),
    ]);
    const parties = new Map(list.filter((a) => a.party_id).map((a) => [a.party_id!, a.party_name ?? 'הלקוח']));
    const seen = new Set<string>();
    const out: Recent[] = [];
    for (const l of (data ?? []) as any[]) {
      const k = `${l.party_id}:${l.property_id ?? 'g'}`;
      if (seen.has(k)) continue;
      const a = l.property_id ? list.find((x) => x.property_id === l.property_id) : null;
      if (l.property_id ? !a : !parties.has(l.party_id)) continue;
      seen.add(k);
      out.push({ party_id: l.party_id, property_id: l.property_id, client: parties.get(l.party_id) ?? a?.party_name ?? 'הלקוח', place: a ? apartmentTitle(a) : 'כללי', at: l.created_at });
      if (out.length === 10) break;
    }
    return out;
  };

  const showClient = async (party: string, name: string) => {
    if (st.options.mode === 'history') return menu(askPeriod(name), 'history_period', { client: party, client_name: name });
    const list = await some({ party });
    if (list.length === 1 && st.options.mode !== 'go') return assign(party, list[0], null, name);
    return menu(chooseApartment(list, `איזו דירה של ${name}?`), 'pick_apartment', { client: party, client_name: name, client_country: list[0]?.country_code ?? null });
  };

  // A typed search shows apartments, not clients (decision 334): the apartments of the clients
  // whose name matches, and the apartments whose code, address or city match.
  const findApartments = async (q: string): Promise<Apartment[]> => {
    const { data: found } = await admin.rpc('team_bot_clients', { p_user: member.user_id, p_q: q });
    const clients = ((found ?? []) as Client[]).slice(0, 10);
    const lists = await Promise.all(clients.map((c) => some({ party: c.party_id }).then((l) => l.map((a) => ({ ...a, party_id: c.party_id, party_name: c.name })))));
    const n = q.trim().toUpperCase().replace(/^ד\s*/, '');
    const list = await all();
    const byCode = list.filter((a) => a.short_code && a.short_code === n);
    const names = await placeNames();
    const more = byCode.length ? byCode : matchApartments(list, q, (a) => names.get(a.property_id) ?? '');
    const seen = new Map<string, Apartment>();
    for (const a of [...lists.flat(), ...more]) if (!seen.has(a.property_id)) seen.set(a.property_id, a);
    return [...seen.values()].sort((x, y) => x.city.localeCompare(y.city, 'he') || x.label.localeCompare(y.label, 'he', { numeric: true }));
  };
  const showFound = async (q: string) => {
    const mode = st.options.mode;
    const list = await findApartments(q);
    if (!list.length) {
      await save({ step: 'search', options: { mode } });
      return say({ kind: 'text', text: `לא נמצאה דירה עם "${q.slice(0, 40)}". אפשר להקליד שוב שם לקוח, קוד דירה או כתובת, או "ביטול".` });
    }
    if (list.length === 1) return assign(list[0].party_id!, list[0], null, list[0].party_name ?? undefined);
    return listFound(list, `נמצאו ${list.length} דירות:`, q);
  };
  // Found apartments (decision 337): over 10, all of them in one text, then a list of 9 with "more".
  const listFound = async (list: Apartment[], heading: string, q: string) => {
    if (list.length > 10) await say({ kind: 'text', text: foundText(list) });
    return menu(foundPage(list, heading), 'pick_apartment', { q });
  };

  const sendHistory = async (party: string, name: string, days: number) => {
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const [list, { data }] = await Promise.all([
      some({ party }),
      admin.from('team_log').select('id, created_at, author_name, body, media_kind, media_path, property_id').eq('party_id', party).gte('created_at', since).order('created_at').limit(200),
    ]);
    const labels = new Map(list.map((a) => [a.property_id, a]));
    // Inside an apartment's conversation, only that apartment (decision 333).
    const only: string | null = st.options.cont?.party === party ? (st.options.cont?.property ?? null) : null;
    const lines = (data ?? []).filter((l: any) => only ? l.property_id === only : (!l.property_id || labels.has(l.property_id)))
      .map((l: any) => ({ ...l, short_code: labels.get(l.property_id)?.short_code ?? null, label: labels.get(l.property_id)?.label ?? null }));
    // Each line as its own message, in order (decision 316); a picture or file as itself.
    const shown = [...lines].sort((x: any, y: any) => x.created_at.localeCompare(y.created_at)).slice(-HISTORY_MAX);
    await Promise.all(shown.filter((l: any) => l.media_path).map(async (l: any) => {
      const { data: signed } = await admin.storage.from('whatsapp').createSignedUrl(l.media_path, 3600);
      l.media_url = signed?.signedUrl ?? null;
    }));
    const code = only ? labels.get(only)?.short_code : null;
    const outs = history(code ? `${name} · ${codeName(code)}` : name, days, lines, `${APP()}/messages?tab=team&client=${party}`);
    // After the heading, one message per line; a recording is followed by its heading as text.
    let j = -1;
    for (const [k, o] of outs.entries()) {
      const prev = outs[k - 1];
      if (k > 0 && !(prev?.kind === 'media' && prev.media === 'audio')) j++;
      const wamid = await say(o).catch((e) => { console.error('team-bot history', (e as Error).message); return null; });
      const l: any = j >= 0 ? shown[j] : null;
      if (wamid && l?.id) await admin.from('team_bot_notices').insert({ wa_message_id: wamid, log_id: l.id, phone: member.phone });
    }
    // Inside a conversation, it goes on after the history.
    const c = st.options.cont;
    await save(c?.party ? { step: 'cont', options: { cont: c }, last_at: new Date().toISOString() } : { step: 'idle', options: {}, last_party_id: party, last_at: new Date().toISOString() });
  };

  // A tapped choice.
  if (replyId === 'pin:recent') return menu(recentList(await recentConversations()), 'recent');
  if (replyId === 'pin:cont') {
    const c = st.options.cont;
    if (c?.party) return enter(c.party, c.property ? await byId(c.property) ?? (await some({ party: c.party })).find((x) => x.property_id === c.property) ?? null : null, c.country, c.name);
    if (st.last_party_id) return enterById(st.last_party_id, st.last_property_id);
    return say({ kind: 'text', text: 'אין עדיין שיחה אחרונה. אפשר לבחור ב"שיחות אחרונות" או לחפש לקוח.' });
  }
  if (replyId?.startsWith('r:')) {
    const [, party, prop] = replyId.split(':');
    return enterById(party, prop === 'g' ? null : prop);
  }
  // An apartment row from an older list (two lists open at once) still counts: the apartment is
  // one the member may see, so it is never "no longer valid".
  if (replyId?.startsWith('p:') && !(st.options.ids ?? []).includes(replyId)) {
    const a = await byId(replyId.slice(2));
    if (a?.party_id) return assign(a.party_id, a, null, a.party_name ?? undefined);
  }
  if (replyId) {
    if (!(st.options.ids ?? []).includes(replyId)) return say({ kind: 'text', text: 'הבחירה הזו כבר לא בתוקף. אפשר לכתוב שוב.' });
    if (replyId === 'cancel') { await save({ step: 'idle', options: {}, pending: [] }); return say({ kind: 'text', text: 'בוטל. ההודעה נשארת בהודעות הצוות, ממתינה לשיוך.' }); }
    if (replyId === 'mine') {
      const list = await some({ manager: member.party_id });
      if (!list.length) return say({ kind: 'text', text: 'לא נמצאו דירות שאתה מנהל. אפשר לבחור "לפי עיר".' });
      return menu(chooseApartment(list, 'הדירות שלך:'), 'pick_apartment', { mine: true });
    }
    if (replyId === 'city') return menu(chooseCity(await all()), 'pick_city');
    if (replyId === 'search') { await save({ step: 'search', options: { mode: st.options.mode } }); return say({ kind: 'text', text: st.options.mode === 'history' ? 'הקלד חלק משם הלקוח' : 'הקלד חלק משם הלקוח, קוד דירה או כתובת' }); }
    if (replyId.startsWith('more:') && st.options.q) {
      const list = await findApartments(st.options.q);
      return menu(foundPage(list, `נמצאו ${list.length} דירות:`, Number(replyId.slice(5))), 'pick_apartment', { q: st.options.q });
    }
    if (replyId.startsWith('city:')) {
      const city = replyId.slice(5);
      if (st.options.q) return listFound((await findApartments(st.options.q)).filter((a) => a.city === city), `${city}:`, st.options.q);
      if (st.options.mine || st.options.client) {
        const list = (await some(st.options.client ? { party: st.options.client } : { manager: member.party_id })).filter((a) => a.city === city);
        return menu(chooseApartment(list, `${city}:`), 'pick_apartment');
      }
      // Up to 10 apartments in the city: the apartments themselves (decision 334).
      const inCity = (await all()).filter((a) => a.city === city);
      if (inCity.length <= 10) return menu(chooseApartment(inCity, `${city}:`), 'pick_apartment');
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
    if (replyId === 'h:1' || replyId === 'h:7' || replyId === 'h:30') return sendHistory(st.options.client, st.options.client_name ?? 'הלקוח', Number(replyId.slice(2)));
    if (replyId === 'hc') { await save({ step: 'search', options: { mode: 'history' } }); return say({ kind: 'text', text: 'על איזה לקוח? הקלד חלק מהשם' }); }
    return;
  }

  let text = String(msg.body ?? '').trim();
  // A voice message (decision 336): turned into text, then read like a typed line, by the same
  // fixed rules ("חיפוש נימני", "ה הדוד נשבר"). The recording is kept with its text.
  const heard = msg.kind === 'audio' && msg.media_path && !text ? await transcribe(admin, msg.media_path) : null;
  if (heard) {
    text = heard;
    await admin.from('messages').update({ body: `🎤 ${heard}` }).eq('id', msg.id);
  }
  const isText = msg.kind === 'text' || !!heard;

  // A swipe-reply to a line the bot brought (decision 319): saved on the same client and apartment,
  // and sent to everyone, like a reply in the client's group.
  if (msg.reply_to) {
    const { data: n } = await admin.from('team_bot_notices').select('log_id').eq('wa_message_id', msg.reply_to).eq('phone', member.phone).maybeSingle();
    let logId: string | null = n?.log_id ?? null;
    // A "נשמר על" sent before its notice was kept (before v28): the member's line assigned in the
    // seconds before that confirmation.
    if (!logId) {
      const { data: q } = await admin.from('messages').select('body, created_at').eq('wa_message_id', msg.reply_to).eq('direction', 'out').maybeSingle();
      if (q?.body?.startsWith('נשמר על')) {
        const t = new Date(q.created_at).getTime();
        const { data: l } = await admin.from('team_log').select('id').eq('author_phone', member.phone).not('party_id', 'is', null)
          .gte('assigned_at', new Date(t - 30_000).toISOString()).lte('assigned_at', new Date(t + 5_000).toISOString()).order('assigned_at', { ascending: false }).limit(1).maybeSingle();
        logId = l?.id ?? null;
        if (logId) await admin.from('team_bot_notices').insert({ wa_message_id: msg.reply_to, log_id: logId, phone: member.phone });
      }
    }
    const { data: orig } = logId ? await admin.from('team_log').select('id, party_id, property_id, country_code').eq('id', logId).maybeSingle() : { data: null };
    if (orig?.party_id && (await all()).some((a) => a.party_id === orig.party_id)) {
      const { data: line, error } = await admin.from('team_log').insert({
        source: 'whatsapp', author_user_id: member.user_id, author_phone: member.phone, author_name: member.name,
        body: text || (msg.media_path ? null : `[${msg.kind}]`), media_path: msg.media_path ?? null, media_kind: msg.kind === 'text' ? null : msg.kind, message_id: msg.id,
        party_id: orig.party_id, property_id: orig.property_id, country_code: orig.country_code, assigned_at: new Date().toISOString(), reply_to: orig.id,
      }).select('id').single();
      if (error) throw error;
      const sent = await notify(admin, [line.id]);
      return say({ kind: 'text', text: sent ? `נשלח ל-${sent === 1 ? 'אדם אחד' : `${sent} אנשים`} ונשמר.` : 'נשמר. אין עוד מישהו שמקבל הודעות על הלקוח הזה.' });
    }
  }

  // A private line (decision 329): "פרטי יוסי …" goes only to that member, not on any client, and is
  // not kept in the team log. A swipe-reply to a private line goes back to its author the same way.
  const priv = isText || msg.media_path ? privateOf(text, PRIVATE_TO()) : null;
  let privTo: string | null = priv?.to ?? null;
  let privBody = priv?.rest ?? '';
  if (!privTo && msg.reply_to) {
    const { data: orig } = await admin.from('messages').select('body').eq('wa_message_id', msg.reply_to).eq('conversation_id', conv).maybeSingle();
    const back = privateAuthor(orig?.body ?? null);
    if (back) { privTo = back; privBody = text; }
  }
  if (privTo) {
    const { data: to } = await admin.from('team_bot_members').select('phone, name, user_id, party_id').eq('name', privTo).eq('active', true).limit(1).maybeSingle();
    if (!to) return say({ kind: 'text', text: `לא נמצא חבר בוט בשם ${privTo}.` });
    if (!privBody && !msg.media_path) return say({ kind: 'text', text: `מה לכתוב ל${privTo}? כותבים אחרי "פרטי ${privTo}".` });
    const { data: toConv } = await admin.from('conversations').select('id').eq('wa_phone', to.phone).maybeSingle();
    if (!toConv) return say({ kind: 'text', text: `ל${privTo} אין עדיין שיחה עם הבוט.` });
    const head = privateNotice(member.name, privBody);
    try {
      if (msg.media_path) {
        const { data: signed } = await admin.storage.from('whatsapp').createSignedUrl(msg.media_path, 6 * 3600);
        const media = (['image', 'video', 'audio'].includes(msg.kind) ? msg.kind : 'document') as 'image' | 'video' | 'audio' | 'document';
        if (signed?.signedUrl) await send(admin, to as Member, toConv.id, { kind: 'media', media, url: signed.signedUrl, caption: head.slice(0, 1024) }, {});
        if (media === 'audio' || !signed?.signedUrl) await send(admin, to as Member, toConv.id, { kind: 'text', text: head }, {});
      } else await send(admin, to as Member, toConv.id, { kind: 'text', text: head }, {});
    } catch {
      return say({ kind: 'text', text: `לא נשלח ל${privTo}: וואטסאפ שולחת רק למי שכתב לבוט ב-24 השעות האחרונות.` });
    }
    if (msg.wa_message_id) await say({ kind: 'reaction', message_id: msg.wa_message_id, emoji: '🔒' }).catch(() => null);
    return;
  }

  if (isText && isCancel(text)) {
    const wasIn = st.step === 'cont';
    await save({ step: 'idle', options: {}, pending: [] });
    return say({ kind: 'text', text: wasIn ? 'יצאת מהשיחה. מה שתכתוב עכשיו ישאל שוב על איזו דירה.' : 'בוטל. מה שנכתב נשאר בהודעות הצוות, ממתין לשיוך.' });
  }

  // The pinned menu, on request.
  if (isText && isMenu(text)) return say(pinMenu(env('TEAM_BOT_NUMBER') || (await admin.from('whatsapp_account').select('display_phone').eq('id', 1).maybeSingle()).data?.display_phone || '972557750300', PRIVATE_TO()));

  // "א" or "אחרונות": the recent conversations.
  if (isText && isRecent(text)) return menu(recentList(await recentConversations()), 'recent');

  // "ה …" or "המשך …": on the last conversation, at once; the word alone goes into it.
  const more = continueOf(text);
  if (more !== null) {
    const c0 = st.options.cont?.party ? st.options.cont
      : st.last_party_id ? await (async () => {
        const p = st.last_property_id ? (await byId(st.last_property_id)) ?? (await some({ party: st.last_party_id! })).find((x) => x.property_id === st.last_property_id) ?? null : null;
        const mine = p ? [p] : await some({ party: st.last_party_id! });
        if (!mine.length) return null;
        return { party: st.last_party_id, property: p?.property_id ?? null, country: mine[0].country_code, name: mine[0].party_name ?? 'הלקוח', place: p ? apartmentTitle(p) : 'כללי ללקוח' };
      })() : null;
    if (!more && !msg.media_path) {
      if (!c0) return say({ kind: 'text', text: 'אין עדיין שיחה אחרונה. אפשר "א" לשיחות האחרונות או "ח" ושם לחיפוש.' });
      const o = withHistory(inConversation(c0.name, c0.place));
      await save({ step: 'cont', pending: [], options: { cont: c0, client: c0.party, client_name: c0.name, ids: idsOf(o) }, last_at: new Date().toISOString() });
      return say(o);
    }
    text = more;
    if (c0) {
      st.step = 'cont'; st.options = { cont: c0 }; st.last_at = new Date().toISOString();
      if (st.last_party_id !== c0.party) st.last_party_id = c0.party;
    }
  }

  // "חיפוש נימני" or "ח נימני", from the menu's search link: the conversation to go into.
  const q = isText ? searchOf(text) : null;
  if (q !== null) {
    if (!q) { await save({ step: 'search', options: { mode: 'go' } }); return say({ kind: 'text', text: 'הקלד חלק משם הלקוח, קוד דירה או כתובת' }); }
    st.options = { mode: 'go' };
    return showFound(q);
  }

  // Typed letters of a client's name.
  if (isText && st.step === 'search' && st.options.mode !== 'history') return showFound(text);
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

  // In a conversation (decision 329): saved there at once, sent to the others, and marked ✓.
  const c = st.options.cont;
  if (st.step === 'cont' && c?.party && st.last_at && Date.now() - Date.parse(st.last_at) < CONT_MS && !(isText && splitCode(text) && (await all()).some((a) => a.short_code === splitCode(text)!.code))) {
    const { data: line, error } = await admin.from('team_log').insert({
      source: 'whatsapp', author_user_id: member.user_id, author_phone: member.phone, author_name: member.name,
      body: text || (msg.media_path ? null : `[${msg.kind}]`), media_path: msg.media_path ?? null, media_kind: msg.kind === 'text' ? null : msg.kind, message_id: msg.id,
      party_id: c.party, property_id: c.property, country_code: c.country, assigned_at: new Date().toISOString(),
    }).select('id').single();
    if (error) throw error;
    await save({ last_at: new Date().toISOString() });
    if (msg.wa_message_id) await say({ kind: 'reaction', message_id: msg.wa_message_id, emoji: '✅' }).catch(() => null);
    await notify(admin, [line.id]);
    return;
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
    body: text || (msg.media_path ? null : `[${msg.kind}]`), media_path: msg.media_path ?? null, media_kind: msg.kind === 'text' ? null : msg.kind, message_id: msg.id,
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
  const where = apt ? apartmentTitle(apt) : 'כללי ללקוח';
  const confirm = (async () => {
    const { data: conv } = await admin.from('conversations').select('id').eq('wa_phone', member.phone).maybeSingle();
    const wamid = conv ? await send(admin, member, conv.id, saved(mine[0].party_name, where, ids.length), {}) : null;
    if (wamid) await admin.from('team_bot_notices').insert({ wa_message_id: wamid, log_id: ids[0], phone: member.phone });
    await notify(admin, ids);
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

// ---------------------------------------------------------------------------
// The client's "group" (decision 319): each line goes to every member who may see the client,
// except the writer. Inside WhatsApp's 24 hours as a plain message (a picture as itself); outside
// them only through the approved template TEAM_NOTICE_TEMPLATE, if there is one (else the line
// waits in the system). Returns how many got it.
// ---------------------------------------------------------------------------
const DAY_MS = 24 * 3600 * 1000;
export async function notify(admin: SupabaseClient<any, any, any>, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const { data: lines } = await admin.from('team_log').select('id, author_name, author_phone, author_user_id, body, media_kind, media_path, party_id, property_id')
    .in('id', ids).not('party_id', 'is', null).order('created_at');
  let count = 0;
  const reached = new Set<string>();
  for (const l of (lines ?? []) as any[]) {
    const [{ data: who }, { data: party }, { data: prop }, signed] = await Promise.all([
      admin.rpc('team_bot_audience', { p_party: l.party_id, p_property: l.property_id }),
      admin.from('parties').select('display_name').eq('id', l.party_id).maybeSingle(),
      l.property_id ? admin.from('properties').select('short_code').eq('id', l.property_id).maybeSingle() : Promise.resolve({ data: null }),
      l.media_path ? admin.storage.from('whatsapp').createSignedUrl(l.media_path, 6 * 3600) : Promise.resolve({ data: null }),
    ]);
    let place = 'כללי';
    if (l.property_id) place = (prop as any)?.short_code ? codeName((prop as any).short_code) : ((await admin.rpc('team_bot_label', { p_property: l.property_id })).data as string | null) ?? 'דירה';
    const client = (party as any)?.display_name ?? 'הלקוח';
    for (const m of ((who ?? []) as Member[]).filter((x) => x.phone !== l.author_phone && !(l.author_user_id && x.user_id === l.author_user_id))) {
      try {
        const { data: conv } = await admin.from('conversations').select('id').eq('wa_phone', m.phone).maybeSingle();
        if (!conv) continue;
        const { data: last } = await admin.from('messages').select('created_at').eq('conversation_id', conv.id).eq('direction', 'in')
          .order('created_at', { ascending: false }).limit(1).maybeSingle();
        const open = !!last && Date.now() - Date.parse(last.created_at) < DAY_MS - 5 * 60 * 1000;
        const o = open ? notice(l.author_name, client, place, l.body, l.media_kind, (signed as any)?.data?.signedUrl ?? null)
          : env('TEAM_NOTICE_TEMPLATE') ? noticeTemplate(env('TEAM_NOTICE_TEMPLATE'), env('TEAM_NOTICE_LANG') || 'he', l.author_name, client, place, l.body, l.media_kind) : null;
        if (!o) continue;
        const wamid = await send(admin, m, conv.id, o, {});
        if (wamid) await admin.from('team_bot_notices').insert({ wa_message_id: wamid, log_id: l.id, phone: m.phone });
        reached.add(m.phone);
      } catch (e) {
        console.error('team-bot notify', (e as Error).message);
      }
    }
    count = reached.size;
  }
  return count;
}

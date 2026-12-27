// The team bot (decision 309). whatsapp-webhook calls it, with the service role key, for each new
// message from a number in app.team_bot_members:
//   { message_id, phone, reply_id? }   message_id: app.messages; reply_id: the id of the menu
//                                      choice the person tapped (a button or a list row)
// A fixed menu, no AI: the message becomes a line in app.team_log, waiting for its apartment,
// and the bot asks which one (the same as before, the manager's apartments, or a search by the
// client's name), or takes an apartment code ("B17 …") at once. "היסטוריה" sends a client's lines
// of the last week or month, as written. It looks up only what the member's employee may read.
// Its messages go out through the connected number (inside WhatsApp's 24 hours, since the member
// has just written) and are kept in the inbox with origin 'bot'.
// Secrets: as whatsapp-send (WA_API_BASE, WA_API_KEY through Dualhook); optional APP_URL for the link.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import {
  type Apartment, type Client, type Outgoing, apartmentTitle, askPeriod, askWhich, asText, chooseApartment, chooseClient,
  history, idsOf, isCancel, isHistory, payload, saved, splitCode,
} from './logic.ts';

const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin = createClient(Deno.env.get('SUPABASE_URL')!, SERVICE, { auth: { persistSession: false }, db: { schema: 'app' } });
const env = (k: string) => Deno.env.get(k) ?? '';
const GRAPH = () => env('WA_API_BASE') || `https://graph.facebook.com/${env('WA_GRAPH_VERSION') || 'v27.0'}`;
const APP = () => (env('APP_URL') || 'https://seethefuture-office.pages.dev').replace(/\/$/, '');
const SAME_WITHIN_MS = 60 * 60 * 1000;

type State = {
  phone: string; step: string; pending: string[]; options: Record<string, any>;
  last_party_id: string | null; last_property_id: string | null; last_at: string | null;
};
type Member = { phone: string; name: string; user_id: string | null; party_id: string | null };

async function send(member: Member, conversation: string, o: Outgoing) {
  const [{ data: acct }, { data: sec }] = await Promise.all([
    admin.from('whatsapp_account').select('phone_number_id').eq('id', 1).maybeSingle(),
    admin.from('whatsapp_secret').select('token').eq('id', 1).maybeSingle(),
  ]);
  const key = env('WA_API_KEY') || sec?.token;
  if (!acct?.phone_number_id || !key) throw new Error('whatsapp not connected');
  const r = await fetch(`${GRAPH()}/${acct.phone_number_id}/messages`, {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload(member.phone.replace(/\D/g, ''), o)),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`send: ${j.error?.code ?? r.status} ${j.error?.message ?? ''}`);
  const now = new Date().toISOString();
  await admin.from('messages').insert({
    conversation_id: conversation, direction: 'out', body: asText(o), kind: o.kind === 'text' ? 'text' : 'interactive', origin: 'bot',
    status: 'sent', wa_message_id: j.messages?.[0]?.id ?? null, wa_timestamp: now, created_at: now,
  });
  await admin.from('conversations').update({ last_message_at: now }).eq('id', conversation);
}

async function apartments(member: Member, f: { party?: string | null; manager?: string | null; code?: string | null }): Promise<Apartment[]> {
  const { data, error } = await admin.rpc('team_bot_properties', { p_user: member.user_id, p_party: f.party ?? null, p_manager: f.manager ?? null, p_code: f.code ?? null });
  if (error) throw error;
  return (data ?? []) as Apartment[];
}

async function oneApartment(member: Member, id: string | null): Promise<Apartment | null> {
  if (!id) return null;
  const { data: p } = await admin.rpc('team_bot_owner', { p_property: id });
  const list = await apartments(member, { party: (p as string | null) ?? null });
  return list.find((a) => a.property_id === id) ?? null;
}

Deno.serve(async (req) => {
  if (req.headers.get('Authorization') !== `Bearer ${SERVICE}`) return new Response('internal only', { status: 403 });
  const b = await req.json().catch(() => ({}));
  const phone = `+${String(b.phone ?? '').replace(/\D/g, '')}`;
  const { data: member } = await admin.from('team_bot_members').select('phone, name, user_id, party_id').eq('phone', phone).eq('active', true).maybeSingle();
  if (!member) return new Response('not a member', { status: 200 });
  const { data: msg } = await admin.from('messages').select('id, conversation_id, body, kind, media_path, created_at').eq('id', b.message_id).maybeSingle();
  if (!msg) return new Response('no message', { status: 200 });
  try {
    await step(member as Member, msg, b.reply_id ? String(b.reply_id) : null);
  } catch (e) {
    console.error('team-bot', (e as Error).message);
    try { await send(member as Member, msg.conversation_id, { kind: 'text', text: 'משהו השתבש אצל הבוט. ההודעה נשמרה בהודעות הצוות וממתינה לשיוך במערכת.' }); } catch { /* nothing more to do */ }
  }
  return new Response('ok', { status: 200 });
});

async function step(member: Member, msg: any, replyId: string | null) {
  const conv = msg.conversation_id as string;
  const say = (o: Outgoing) => send(member, conv, o);
  if (!member.user_id) return say({ kind: 'text', text: 'המספר הזה עוד לא משויך למשתמש במערכת. מנהל המערכת משייך אותו בהודעות הצוות.' });

  const { data: st0 } = await admin.from('team_bot_state').select('*').eq('phone', member.phone).maybeSingle();
  const st: State = st0 ?? { phone: member.phone, step: 'idle', pending: [], options: {}, last_party_id: null, last_property_id: null, last_at: null };
  const save = async (patch: Partial<State>) => {
    Object.assign(st, patch);
    await admin.from('team_bot_state').upsert({ ...st, updated_at: new Date().toISOString() });
  };
  // A menu: sent, and only its choices are taken back.
  const menu = async (o: Outgoing, stepName: string, extra: Record<string, any> = {}) => {
    await say(o);
    await save({ step: stepName, options: { ...st.options, ...extra, ids: idsOf(o) } });
  };

  // The chosen apartment (or general, for the client): every waiting line gets it.
  const assign = async (party: string, property: Apartment | null, generalCountry: string | null) => {
    const ids = st.pending;
    if (ids.length) {
      await admin.from('team_log').update({
        party_id: party, property_id: property?.property_id ?? null, country_code: property?.country_code ?? generalCountry, assigned_at: new Date().toISOString(),
      }).in('id', ids);
    }
    const name = property?.party_name ?? st.options.client_name ?? 'הלקוח';
    await save({ step: 'idle', pending: [], options: {}, last_party_id: party, last_property_id: property?.property_id ?? null, last_at: new Date().toISOString() });
    if (ids.length) await say(saved(name, property ? apartmentTitle(property) : 'כללי ללקוח', ids.length));
    else await say({ kind: 'text', text: 'אין הודעה שממתינה לשיוך.' });
  };

  const showClient = async (party: string, name: string) => {
    if (st.options.mode === 'history') return menu(askPeriod(name), 'history_period', { client: party, client_name: name });
    const list = await apartments(member, { party });
    if (list.length === 1) return assign(party, list[0], null);
    const country = list[0]?.country_code ?? null;
    return menu(chooseApartment(list, `איזו דירה של ${name}?`, { party_id: party }), 'pick_apartment', { client: party, client_name: name, client_country: country, list: list.map((a) => a.property_id) });
  };

  const sendHistory = async (party: string, name: string, days: number) => {
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const allowed = new Set((await apartments(member, { party })).map((a) => a.property_id));
    const { data } = await admin.from('team_log').select('created_at, author_name, body, media_kind, property_id, country_code')
      .eq('party_id', party).gte('created_at', since).order('created_at').limit(200);
    const labels = new Map((await apartments(member, { party })).map((a) => [a.property_id, a]));
    const lines = (data ?? []).filter((l: any) => !l.property_id || allowed.has(l.property_id))
      .map((l: any) => ({ ...l, short_code: labels.get(l.property_id)?.short_code ?? null, label: labels.get(l.property_id)?.label ?? null }));
    await save({ step: 'idle', options: {}, last_party_id: party, last_at: new Date().toISOString() });
    return say(history(name, days, lines, `${APP()}/team-log?client=${party}`));
  };

  // A tapped choice.
  if (replyId) {
    if (!(st.options.ids ?? []).includes(replyId)) return say({ kind: 'text', text: 'הבחירה הזו כבר לא בתוקף. אפשר לכתוב שוב.' });
    if (replyId === 'cancel') { await save({ step: 'idle', options: {}, pending: [] }); return say({ kind: 'text', text: 'בוטל. ההודעה נשארת בהודעות הצוות, ממתינה לשיוך.' }); }
    if (replyId === 'same') {
      const prev = await oneApartment(member, st.last_property_id);
      if (!prev?.party_id) return menu(askWhich(null, !!member.party_id), 'ask');
      return assign(prev.party_id, prev, null);
    }
    if (replyId === 'mine') {
      const list = await apartments(member, { manager: member.party_id });
      if (!list.length) return menu(askWhich(null, false), 'ask');
      return menu(chooseApartment(list, 'הדירות שלך:'), 'pick_apartment', { mine: true });
    }
    if (replyId === 'search') { await save({ step: 'search', options: { mode: st.options.mode } }); return say({ kind: 'text', text: 'הקלד חלק משם הלקוח' }); }
    if (replyId.startsWith('city:')) {
      const city = replyId.slice(5);
      const list = (await apartments(member, st.options.client ? { party: st.options.client } : { manager: member.party_id })).filter((a) => a.city === city);
      const general = st.options.client ? { party_id: st.options.client as string } : undefined;
      return menu(chooseApartment(list, `${city}:`, general), 'pick_apartment', {});
    }
    if (replyId.startsWith('c:')) {
      const party = replyId.slice(2);
      const { data: found } = await admin.rpc('team_bot_clients', { p_user: member.user_id, p_q: st.options.q ?? '' });
      const c = ((found ?? []) as Client[]).find((x) => x.party_id === party);
      return showClient(party, c?.name ?? 'הלקוח');
    }
    if (replyId.startsWith('p:')) {
      const a = await oneApartment(member, replyId.slice(2));
      if (!a?.party_id) return say({ kind: 'text', text: 'לדירה הזו אין בעלים במערכת. אפשר לשייך אותה במערכת, בהודעות הצוות.' });
      return assign(a.party_id, a, null);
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
    if (st.last_party_id) {
      const party = st.last_party_id;
      const list = await apartments(member, { party });
      const name = list[0]?.party_name ?? 'הלקוח';
      return menu(askPeriod(name), 'history_period', { mode: 'history', client: party, client_name: name });
    }
    await save({ step: 'search', options: { mode: 'history' } });
    return say({ kind: 'text', text: 'על איזה לקוח? הקלד חלק מהשם' });
  }

  // An apartment code first: saved at once (with anything that was waiting).
  const code = isText ? splitCode(text) : null;
  if (code) {
    const [a] = await apartments(member, { code: code.code });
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
    body: text || null, media_path: msg.media_path ?? null, media_kind: isText ? null : msg.kind, message_id: msg.id,
    ...(text || msg.media_path ? {} : { body: `[${msg.kind}]` }),
  }).select('id').single();
  if (error) throw error;
  const waiting = st.step !== 'idle' && st.pending.length > 0;
  await save({ pending: [...st.pending, line.id] });
  if (waiting) return;   // the menu is already open: this joins the same choice
  const prev = st.last_at && Date.now() - new Date(st.last_at).getTime() < SAME_WITHIN_MS ? await oneApartment(member, st.last_property_id) : null;
  st.options = {};
  return menu(askWhich(prev, !!member.party_id), 'ask');
}

// Itai's transfers to owners confirmed from the bank's e-mails (SPEC decision 279).
//
//   auth_url    { redirect_uri, state }  admin+TOTP → the Google consent page (Gmail, read only)
//   connect     { code, redirect_uri }   admin+TOTP → keeps the refresh token in app.gmail_account
//   disconnect  {}                       admin+TOTP → revokes the token at Google, deletes the row
//   scan        {}                       anyone (pg_cron every hour); at most once in 50 minutes
//                                        unless an admin asks → reads new Libra credit notices,
//                                        keeps the manager's ones, runs app.match_bank_receipts()
//
// Deployed with verify_jwt off, so that pg_cron can call it. A scan reads only Libra's notices,
// writes only to app.bank_receipts and app.transfer_confirmations, and returns counts, never mail.
// Secrets: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET (a Google Cloud OAuth client, "Web application").

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { fromPayers, parseLibraCredit } from './libra.ts';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const db = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false }, db: { schema: 'app' } });
const CLIENT_ID = Deno.env.get('GOOGLE_CLIENT_ID') ?? '';
const CLIENT_SECRET = Deno.env.get('GOOGLE_CLIENT_SECRET') ?? '';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const QUERY = 'from:librabank.ro subject:"Incasare noua"';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
// Only the app's own address may receive the code (the consent page refuses others anyway).
const goodRedirect = (u: unknown): u is string => typeof u === 'string' && /^(https:\/\/[a-z0-9.-]+|http:\/\/localhost:\d+)\/gmail$/.test(u);

async function callerIsAdmin(req: Request): Promise<string | null> {
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  const caller = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: auth } }, auth: { persistSession: false }, db: { schema: 'app' },
  });
  const { data: me } = await caller.auth.getUser();
  if (!me?.user) return null;
  const [isAdmin, mfa] = await Promise.all([caller.rpc('is_admin'), caller.rpc('mfa_verified')]);
  return isAdmin.data === true && mfa.data === true ? me.user.id : null;
}

async function google(url: string, init: RequestInit = {}) {
  const r = await fetch(url, init);
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Google ${r.status}: ${body.error_description ?? body.error?.message ?? body.error ?? 'error'}`);
  return body;
}

const tokenRequest = (params: Record<string, string>) => google('https://oauth2.googleapis.com/token', {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, ...params }),
});

// The text of a message: every text/plain and text/html part, decoded.
// deno-lint-ignore no-explicit-any
function messageText(part: any): string {
  const own = part?.body?.data && /^text\//.test(part.mimeType ?? '')
    ? new TextDecoder().decode(Uint8Array.from(atob(part.body.data.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)))
    : '';
  return [own, ...(part?.parts ?? []).map(messageText)].join('\n');
}

async function scan(force: boolean) {
  const { data: acc, error } = await db.from('gmail_account').select('*').maybeSingle();
  if (error) throw new Error(error.message);
  if (!acc) return { connected: false };
  if (!force && acc.last_scan_at && Date.now() - Date.parse(acc.last_scan_at) < 50 * 60_000) return { skipped: 'scanned recently' };

  try {
    const { access_token } = await tokenRequest({ grant_type: 'refresh_token', refresh_token: acc.refresh_token });
    const headers = { Authorization: `Bearer ${access_token}` };
    // From the last run (3 days back, for late mail) or from scan_from.
    const fromMs = Math.max(Date.parse(acc.scan_from), acc.last_scan_at ? Date.parse(acc.last_scan_at) - 3 * 86_400_000 : 0);
    const q = `${QUERY} after:${Math.floor(fromMs / 1000)}`;
    const ids: string[] = [];
    let page: string | undefined;
    do {
      const u = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
      u.searchParams.set('q', q); u.searchParams.set('maxResults', '100');
      if (page) u.searchParams.set('pageToken', page);
      const r = await google(u.toString(), { headers });
      ids.push(...(r.messages ?? []).map((m: { id: string }) => m.id));
      page = r.nextPageToken;
    } while (page && ids.length < 1000);

    const known = new Set<string>();
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await db.from('bank_receipts').select('gmail_id').in('gmail_id', ids.slice(i, i + 200));
      for (const r of data ?? []) known.add(r.gmail_id);
    }
    const fresh = ids.filter((id) => !known.has(id));
    let relevant = 0, unreadable = 0;
    for (const id of fresh) {
      const m = await google(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, { headers });
      const c = parseLibraCredit(messageText(m.payload));
      if (!c) { unreadable++; continue; }   // not stored: read again next time, in case the layout is fixed
      const mine = fromPayers(c, acc.payers ?? []);
      const row = mine
        ? { gmail_id: id, relevant: true, bank: 'libra', received_on: c.receivedOn, amount: c.amount, currency: c.currency,
            holder: c.holder, payer: c.payer, details: c.details, reference: c.reference,
            mail_url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(acc.email)}#all/${id}` }
        : { gmail_id: id, relevant: false, status: 'other' };
      const ins = await db.from('bank_receipts').upsert(row, { onConflict: 'gmail_id', ignoreDuplicates: true });
      if (ins.error) throw new Error(ins.error.message);
      if (mine) relevant++;
    }
    const matched = await db.rpc('match_bank_receipts');
    if (matched.error) throw new Error(matched.error.message);
    const result = { mails: ids.length, new: fresh.length, itai: relevant, unreadable, confirmed: matched.data };
    await db.from('gmail_account').update({ last_scan_at: new Date().toISOString(), last_result: result, last_error: null }).eq('id', 1);
    return result;
  } catch (e) {
    await db.from('gmail_account').update({ last_scan_at: new Date().toISOString(), last_error: (e as Error).message }).eq('id', 1);
    throw e;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { body = {}; }
  if (!CLIENT_ID || !CLIENT_SECRET) return reply(503, { error: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set' });

  try {
    if (body.action === 'scan') {
      const admin = await callerIsAdmin(req);
      return reply(200, await scan(admin !== null));
    }
    const adminId = await callerIsAdmin(req);
    if (!adminId) return reply(403, { error: 'admins with TOTP only' });

    switch (body.action) {
      case 'auth_url': {
        if (!goodRedirect(body.redirect_uri) || typeof body.state !== 'string') return reply(400, { error: 'bad request' });
        const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        u.search = new URLSearchParams({
          client_id: CLIENT_ID, redirect_uri: body.redirect_uri, response_type: 'code', scope: SCOPE,
          access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state: body.state,
        }).toString();
        return reply(200, { url: u.toString() });
      }
      case 'connect': {
        if (!goodRedirect(body.redirect_uri) || typeof body.code !== 'string') return reply(400, { error: 'bad request' });
        const t = await tokenRequest({ grant_type: 'authorization_code', code: body.code, redirect_uri: body.redirect_uri });
        if (!t.refresh_token) return reply(400, { error: 'Google did not return a refresh token' });
        if (!String(t.scope ?? '').includes(SCOPE)) return reply(400, { error: 'read access to Gmail was not granted' });
        const profile = await google('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { Authorization: `Bearer ${t.access_token}` } });
        const up = await db.from('gmail_account').upsert({
          id: 1, email: profile.emailAddress, refresh_token: t.refresh_token, connected_by: adminId,
          connected_at: new Date().toISOString(), last_error: null,
        });
        if (up.error) return reply(500, { error: up.error.message });
        return reply(200, { email: profile.emailAddress, scan: await scan(true).catch((e) => ({ error: (e as Error).message })) });
      }
      case 'disconnect': {
        const { data } = await db.from('gmail_account').select('refresh_token').maybeSingle();
        if (data?.refresh_token) {
          await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(data.refresh_token)}`, { method: 'POST' }).catch(() => undefined);
        }
        await db.from('gmail_account').delete().eq('id', 1);
        return reply(200, { ok: true });
      }
      default: return reply(400, { error: 'unknown action' });
    }
  } catch (e) {
    return reply(502, { error: (e as Error).message });
  }
});

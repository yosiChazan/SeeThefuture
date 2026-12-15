import { supabase } from './supabase';

// The connection to the office mailbox that receives the bank's credit notices (SPEC decision 279).
// Google's consent page sends the admin back to /gmail; the code is exchanged in the Edge Function
// gmail-sync, so the client secret and the refresh token never reach the browser.

const STATE_KEY = 'gmail-oauth-state';
const redirectUri = () => `${window.location.origin}/gmail`;

export interface GmailAccount {
  email: string; payers: string[]; scan_from: string; connected_at: string;
  last_scan_at: string | null; last_error: string | null;
  last_result: { mails: number; new: number; itai: number; unreadable: number; confirmed: number } | { skipped: string } | null;
}

export async function gmailCall<T = Record<string, unknown>>(action: string, body: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke('gmail-sync', { body: { action, ...body } });
  if (error) {
    // The function's own message, when there is one.
    const ctx = (error as { context?: Response }).context;
    const msg = ctx ? await ctx.json().then((j: { error?: string }) => j.error).catch(() => null) : null;
    throw new Error(msg ?? error.message);
  }
  return data as T;
}

export async function loadGmail(): Promise<GmailAccount | null> {
  const { data, error } = await supabase.from('gmail_account')
    .select('email, payers, scan_from, connected_at, last_scan_at, last_error, last_result').maybeSingle();
  if (error) throw new Error(error.message);
  return data as GmailAccount | null;
}

export async function startGmailConnect() {
  const state = crypto.randomUUID();
  sessionStorage.setItem(STATE_KEY, state);
  const { url } = await gmailCall<{ url: string }>('auth_url', { redirect_uri: redirectUri(), state });
  window.location.assign(url);
}

export async function finishGmailConnect(code: string, state: string | null) {
  const expected = sessionStorage.getItem(STATE_KEY);
  sessionStorage.removeItem(STATE_KEY);
  if (!expected || state !== expected) throw new Error('החיבור לא התחיל מהמסך הזה. נסו שוב מההגדרות.');
  return gmailCall<{ email: string }>('connect', { code, redirect_uri: redirectUri() });
}

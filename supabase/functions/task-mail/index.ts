// The e-mails of recurring tasks (SPEC decision 320). Called every 10 minutes by pg_cron (and safe
// to call by anyone): sends from the no-reply address the mails app.spawn_recurring_tasks queued
// whose hour has come (app.task_mails_due), and marks each sent or failed. Takes no input, so
// nothing beyond what the office set on a recurring task can come out of it.
// Deployed with verify_jwt off. Secrets: SMTP_USER, SMTP_PASS, MAIL_FROM, optional MAIL_FROM_NAME,
// SMTP_HOST, SMTP_PORT (the same as send-mail); APP_URL optional (the system's address).

import { createClient } from 'jsr:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@6.9.16';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false }, db: { schema: 'app' } });
const env = (k: string) => Deno.env.get(k) ?? '';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Mail { id: string; task_id: string; to_email: string; to_name: string | null; subject: string; body: string; with_link: boolean }

// Links written as [name](address) become "name: address"; a path inside the system gets its address.
const NAMED = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g;
export function mailText(m: Mail, origin: string): string {
  const full = (u: string) => (u.startsWith('/') ? origin + u : u);
  return [
    ...(m.to_name ? [`שלום ${m.to_name},`, ''] : []),
    m.body.trim().replace(NAMED, (_, n: string, u: string) => `${n}: ${full(u)}`),
    ...(m.with_link ? ['', `למשימה במערכת: ${origin}/tasks?task=${m.task_id}`] : []),
    '', 'הודעה אוטומטית ממערכת See the Future.',
  ].join('\n');
}

Deno.serve(async () => {
  if (!env('SMTP_USER') || !env('SMTP_PASS') || !env('MAIL_FROM')) return json(503, { error: 'mail is not set up' });
  const { data, error } = await admin.rpc('task_mails_due');
  if (error) return json(500, { error: error.message });
  const due = (data ?? []) as Mail[];
  if (!due.length) return json(200, { sent: 0 });
  const origin = (env('APP_URL') || 'https://seethefuture-office.pages.dev').replace(/\/$/, '');
  const smtp = nodemailer.createTransport({
    host: env('SMTP_HOST') || 'smtp.gmail.com', port: Number(env('SMTP_PORT') || 465), secure: true,
    auth: { user: env('SMTP_USER'), pass: env('SMTP_PASS') },
  });
  let sent = 0;
  const failed: string[] = [];
  for (const m of due) {
    try {
      await smtp.sendMail({ from: { name: env('MAIL_FROM_NAME') || 'See the Future', address: env('MAIL_FROM') }, to: m.to_email, subject: m.subject, text: mailText(m, origin) });
      await admin.rpc('task_mail_done', { p_id: m.id });
      await admin.from('audit_log').insert({ table_name: 'mail', action: 'send', new_row: { to: m.to_email, subject: m.subject, task_id: m.task_id, recurring: true } });
      sent++;
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      failed.push(msg);
      await admin.rpc('task_mail_done', { p_id: m.id, p_error: msg });
    }
  }
  return json(200, { sent, failed: failed.length });
});

// The e-mails of recurring tasks (SPEC decisions 320, 321), in the words of a task sent by hand.
// Called every 10 minutes by pg_cron (and safe
// to call by anyone): sends from the no-reply address the mails app.spawn_recurring_tasks queued
// whose hour has come (app.task_mails_due), and marks each sent or failed. Takes no input, so
// nothing beyond what the office set on a recurring task can come out of it.
// Deployed with verify_jwt off. Secrets: SMTP_USER, SMTP_PASS, MAIL_FROM, optional MAIL_FROM_NAME,
// SMTP_HOST, SMTP_PORT (the same as send-mail); APP_URL optional (the system's address).

import { createClient } from 'jsr:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@6.9.16';
import { taskMail } from './template.ts';

const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false }, db: { schema: 'app' } });
const env = (k: string) => Deno.env.get(k) ?? '';
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface Mail {
  id: string; task_id: string; to_email: string; to_name: string | null; from_name: string | null;
  subject: string; body: string | null; priority: string; trigger_label: string | null;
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
      const mail = taskMail({ id: m.task_id, subject: m.subject, body: m.body, priority: m.priority, trigger: m.trigger_label },
        m.to_name ?? m.to_email, m.from_name ?? 'See the Future', origin);
      await smtp.sendMail({ from: { name: env('MAIL_FROM_NAME') || 'See the Future', address: env('MAIL_FROM') }, to: m.to_email, subject: mail.subject, text: mail.body });
      await admin.rpc('task_mail_done', { p_id: m.id });
      await admin.from('audit_log').insert({ table_name: 'mail', action: 'send', new_row: { to: m.to_email, subject: `משימה: ${m.subject}`, task_id: m.task_id, recurring: true } });
      sent++;
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      failed.push(msg);
      await admin.rpc('task_mail_done', { p_id: m.id, p_error: msg });
    }
  }
  return json(200, { sent, failed: failed.length });
});

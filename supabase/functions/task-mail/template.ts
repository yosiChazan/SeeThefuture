// The e-mail of a task: the same words as when a task is sent by hand (taskMail in
// web/src/lib/officeTasks.ts; a web test checks the two give the same mail). Decision 321.
const PRIORITY_HE: Record<string, string> = { low: 'נמוכה', medium: 'בינונית', high: 'גבוהה' };
const NAMED = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g;
export function taskMail(t: { subject: string; body: string | null; priority: string; id: string; trigger?: string | null },
                         to: string, from: string, origin: string): { subject: string; body: string } {
  const full = (u: string) => (u.startsWith('/') ? origin + u : u);
  const text = (t.body ?? '').trim().replace(NAMED, (_, n: string, u: string) => `${n}: ${full(u)}`);
  const lines = [
    `שלום ${to},`, '',
    `${from} העביר/ה אליך משימה: ${t.subject}`,
    `עדיפות: ${PRIORITY_HE[t.priority] ?? t.priority}${t.trigger ? ` · ${t.trigger}` : ''}`,
    ...(text ? ['', text] : []),
    '', `למשימה, לתשובה ולעדכון המצב: ${origin}/tasks?task=${t.id}`, '', 'תודה',
  ];
  return { subject: `משימה: ${t.subject}`, body: lines.join('\n') };
}

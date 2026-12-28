// A recurring task's mail (the Edge Function task-mail) has the same words as a task sent by hand (decision 321).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskMail } from './officeTasks.ts';
import { taskMail as fnTaskMail } from '../../../supabase/functions/task-mail/template.ts';

test('the recurring task mail is the mail of a task sent by hand', () => {
  for (const t of [
    { id: 'abc', subject: 'דוח חודשי', body: 'ראו [הדוח](/clients/1) וגם [קובץ](https://x.y/z)', priority: 'high' as const, trigger: 'לקוח' },
    { id: 'def', subject: 'בדיקה', body: null, priority: 'low' as const, trigger: null },
  ]) assert.deepEqual(fnTaskMail(t, 'דנה', 'יוסי', 'https://app'), taskMail(t, 'דנה', 'יוסי', 'https://app'));
});

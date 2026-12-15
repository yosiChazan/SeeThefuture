import { Alert, Badge, Button, Group, Paper, Stack, TagsInput, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconBrandGmail, IconRefresh } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useEffect, useState } from 'react';
import { gmailCall, loadGmail, startGmailConnect } from '../lib/gmail';
import { supabase } from '../lib/supabase';

// Settings: the mailbox that receives Libra's credit notices (SPEC decision 279). Admin only.
export function GmailSettings() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['gmail'], queryFn: loadGmail });
  const [payers, setPayers] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { setPayers(q.data?.payers ?? []); }, [q.data]);
  const d = q.data;

  async function run(what: string, f: () => Promise<unknown>, ok?: (r: unknown) => string) {
    setBusy(what);
    try {
      const r = await f();
      if (ok) notifications.show({ color: 'teal', message: ok(r) });
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); }
    setBusy(null);
    await qc.invalidateQueries({ queryKey: ['gmail'] });
    await qc.invalidateQueries({ queryKey: ['bank-receipts'] });
    await qc.invalidateQueries({ queryKey: ['owner-transfers'] });
  }

  const res = d?.last_result && 'mails' in d.last_result ? d.last_result : null;
  return (
    <Paper withBorder p="md">
      <Group justify="space-between" mb="sm">
        <Group gap="xs"><IconBrandGmail size={22} /><Title order={4}>אימות העברות של איתי מהמייל</Title></Group>
        {d ? <Badge color="teal" variant="light">{d.email}</Badge> : <Badge color="gray" variant="light">לא מחובר</Badge>}
      </Group>
      <Stack gap="sm">
        <Text size="sm">
          בנק Libra שולח למייל של המשרד הודעה על כל זיכוי בחשבון של בעלים ("Incasare noua"). פעם בשעה המערכת קוראת את ההודעות החדשות
          (קריאה בלבד, רק הודעות של Libra), ומה שהגיע מהחברה של איתי מותאם להעברה לבעלים שממתינה לאימות: סכום ומטבע זהים, תאריך קרוב,
          ושם הבעלים או מספר החוזה. התאמה ודאית מאשרת את ההעברה לבד; השאר מחכות בלוח הראשי לבדיקה.
        </Text>
        <Group>
          <Button leftSection={<IconBrandGmail size={16} />} variant={d ? 'default' : 'filled'} loading={busy === 'connect'}
            onClick={() => run('connect', startGmailConnect)}>{d ? 'חיבור מחדש' : 'חיבור ל-Gmail'}</Button>
          {d && <Button leftSection={<IconRefresh size={16} />} variant="light" loading={busy === 'scan'}
            onClick={() => run('scan', () => gmailCall('scan'), (r) => {
              const x = r as { new?: number; itai?: number; confirmed?: number };
              return `נקראו ${x.new ?? 0} הודעות חדשות, ${x.itai ?? 0} מאיתי, ${x.confirmed ?? 0} העברות אומתו`;
            })}>בדיקה עכשיו</Button>}
          {d && <Button color="red" variant="subtle" loading={busy === 'disconnect'}
            onClick={() => run('disconnect', () => gmailCall('disconnect'), () => 'Gmail נותק')}>ניתוק</Button>}
        </Group>
        {!d && <Text size="xs" c="dimmed">בחלון של Google בוחרים את תיבת המייל שמקבלת את ההודעות של Libra.</Text>}
        {d && (
          <>
            <Text size="xs" c="dimmed">
              מחובר מ-{dayjs(d.connected_at).format('DD.MM.YYYY')}
              {d.last_scan_at && ` · בדיקה אחרונה ${dayjs(d.last_scan_at).format('DD.MM.YYYY HH:mm')}`}
              {res && ` · ${res.new} הודעות חדשות, ${res.itai} מאיתי, ${res.confirmed} אומתו`}
              {res && res.unreadable > 0 && ` · ${res.unreadable} לא נקראו`}
            </Text>
            {d.last_error && <Alert color="red" title="הבדיקה האחרונה נכשלה">{d.last_error}. אם החיבור בוטל ב-Google, לוחצים "חיבור מחדש".</Alert>}
            <TagsInput label="מי משלם (חלק מהשם של המעביר אצל הבנק)" description="זיכוי ממעביר אחר (שוכר, חברה אחרת) לא נשמר בכלל"
              dir="ltr" value={payers} onChange={setPayers} />
            <Group>
              <Button size="xs" variant="default" loading={busy === 'payers'} disabled={!payers.length || payers.join() === d.payers.join()}
                onClick={() => run('payers', async () => {
                  const r = await supabase.from('gmail_account').update({ payers }).eq('id', 1);
                  if (r.error) throw new Error(r.error.message);
                }, () => 'נשמר')}>שמירה</Button>
            </Group>
          </>
        )}
      </Stack>
    </Paper>
  );
}

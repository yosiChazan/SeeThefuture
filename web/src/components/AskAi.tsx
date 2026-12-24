import { ActionIcon, Anchor, Box, Button, Collapse, Drawer, Group, Loader, Paper, ScrollArea, Stack, Text, Textarea, Tooltip, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconChevronLeft, IconDatabaseSearch, IconRefresh, IconSparkles } from '@tabler/icons-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { splitLinks } from '../lib/links';
import { supabase } from '../lib/supabase';

// The AI window on every screen (decision 304): a tab on the edge of the screen pulls out a panel
// where a staff member asks anything about the data. The AI answers from the database with this
// person's own rights (the function ask-ai, read-only queries). The chat stays while moving
// between screens and is kept for this browser tab only; nothing is stored on the server.
interface Query { purpose: string; sql: string; rows: number | null; error: string | null }
interface Turn { q: string; a: string; queries: Query[]; error?: boolean }
const KEY = 'ask-ai-chat';
const load = (): Turn[] => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? '[]'); } catch { return []; } };

const EXAMPLES = [
  'כמה דירות יש לנו בכל מדינה, ובכמה מהן יש חוזה פעיל?',
  'מה היתרה של הלקוח הזה בכל קופה?',
  'אילו חוזים מסתיימים בשלושת החודשים הקרובים?',
  'כמה שכירות נרשמה ברומניה החודש, לפי מטבע?',
];

// The answer's text with its links: a page of the app opens here, another address in a new tab.
function AnswerText({ text }: { text: string }) {
  return (
    <Text size="sm" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {splitLinks(text).map((p, i) => !('url' in p)
        ? <Fragment key={i}>{p.text}</Fragment>
        : p.url.startsWith('/')
          ? <Anchor key={i} component={Link} to={p.url} c="blue.7">{p.label ?? p.url}</Anchor>
          : /^https?:\/\//i.test(p.url)
            ? <Anchor key={i} href={p.url} target="_blank" rel="noopener noreferrer" c="blue.7">{p.label ?? p.url}</Anchor>
            : <Fragment key={i}>{p.label ?? p.url}</Fragment>)}
    </Text>
  );
}

function Queries({ queries }: { queries: Query[] }) {
  const [open, setOpen] = useState(false);
  if (!queries.length) return null;
  return (
    <Box>
      <UnstyledButton onClick={() => setOpen((o) => !o)}>
        <Group gap={4}>
          {open ? <IconChevronDown size={12} /> : <IconChevronLeft size={12} />}
          <Text size="xs" c="dimmed">איך בדקתי ({queries.length} {queries.length === 1 ? 'שאילתה' : 'שאילתות'})</Text>
        </Group>
      </UnstyledButton>
      <Collapse in={open}>
        <Stack gap={6} mt={4}>
          {queries.map((x, i) => (
            <Box key={i}>
              <Text size="xs" fw={600}>{x.purpose || 'שאילתה'} · {x.error ? <Text span size="xs" c="red">שגיאה</Text> : `${x.rows} שורות`}</Text>
              <Text size="xs" ff="monospace" c="dimmed" dir="ltr" style={{ whiteSpace: 'pre-wrap', textAlign: 'left' }}>{x.sql}</Text>
              {x.error && <Text size="xs" c="red" dir="ltr" style={{ textAlign: 'left' }}>{x.error}</Text>}
            </Box>
          ))}
        </Stack>
      </Collapse>
    </Box>
  );
}

export function AskAi() {
  const [opened, setOpened] = useState(false);
  const [turns, setTurns] = useState<Turn[]>(load);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const { pathname, search } = useLocation();
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => { try { sessionStorage.setItem(KEY, JSON.stringify(turns.slice(-30))); } catch { /* full or private */ } }, [turns]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [turns, busy, opened]);

  async function ask(text = q) {
    const question = text.trim();
    if (!question || busy) return;
    setBusy(true); setQ('');
    // The screen the person is on, so "this client" means the card that is open.
    const title = document.querySelector('main h1, main h2, main h3')?.textContent?.trim() ?? '';
    const history = turns.filter((t) => !t.error).slice(-8).map((t) => ({ q: t.q, a: t.a }));
    const { data, error } = await supabase.functions.invoke('ask-ai', { body: { question, history, page: { path: pathname + search, title } } });
    if (error) {
      let msg = error.message;
      try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* keep */ }
      setTurns((t) => [...t, { q: question, a: `לא התקבלה תשובה: ${msg}`, queries: [], error: true }]);
    } else {
      const d = data as { answer?: string; queries?: Query[] };
      setTurns((t) => [...t, { q: question, a: String(d?.answer ?? ''), queries: d?.queries ?? [] }]);
    }
    setBusy(false);
  }

  return (
    <>
      {!opened && (
        <Tooltip label="שאלה ל-AI על כל הנתונים במערכת" position="right">
          <UnstyledButton onClick={() => setOpened(true)} aria-label="חלון AI"
            style={{ position: 'fixed', left: 0, top: '45%', zIndex: 150, background: 'var(--mantine-color-violet-6)', color: 'white',
              borderRadius: '0 8px 8px 0', padding: '12px 6px', boxShadow: 'var(--mantine-shadow-md)', writingMode: 'vertical-rl' }}>
            <Group gap={6} wrap="nowrap" style={{ writingMode: 'vertical-rl' }}>
              <IconSparkles size={16} style={{ transform: 'rotate(90deg)' }} />
              <Text size="sm" fw={600} c="white">שאל את ה-AI</Text>
            </Group>
          </UnstyledButton>
        </Tooltip>
      )}
      <Drawer opened={opened} onClose={() => setOpened(false)} position="right" size={460} withOverlay={false} lockScroll={false} trapFocus={false}
        closeOnClickOutside={false} shadow="xl" padding="sm" zIndex={190}
        styles={{ content: { display: 'flex', flexDirection: 'column' }, body: { flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 } }}
        title={<Group gap={6}><IconSparkles size={18} color="var(--mantine-color-violet-6)" /><Text fw={700}>שאל את ה-AI</Text></Group>}>
        <ScrollArea style={{ flex: 1 }} offsetScrollbars>
          <Stack gap="sm" pb="sm">
            {!turns.length && (
              <Stack gap={6}>
                <Text size="sm" c="dimmed">אפשר לשאול כל שאלה על הנתונים: לקוחות, נכסים, חוזים, תנועות ויתרות, משימות ושיחות.
                  ה-AI רואה בדיוק מה שאתה רואה במערכת, וקורא בלבד: הוא לא משנה שום דבר.</Text>
                {EXAMPLES.map((e) => <Button key={e} size="compact-sm" variant="light" color="violet" justify="start" styles={{ label: { whiteSpace: 'normal', textAlign: 'right' } }} h="auto" py={4} onClick={() => ask(e)}>{e}</Button>)}
              </Stack>
            )}
            {turns.map((t, i) => (
              <Stack key={i} gap={4}>
                <Paper p="xs" radius="md" bg="violet.0" style={{ alignSelf: 'flex-start', maxWidth: '90%' }}>
                  <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{t.q}</Text>
                </Paper>
                <Paper p="xs" radius="md" withBorder bg={t.error ? 'red.0' : undefined}>
                  <AnswerText text={t.a} />
                </Paper>
                <Queries queries={t.queries} />
              </Stack>
            ))}
            {busy && <Group gap="xs"><Loader size="xs" color="violet" /><Text size="sm" c="dimmed">בודק בנתונים… (שאלה מורכבת יכולה לקחת עד דקה)</Text></Group>}
            <div ref={bottom} />
          </Stack>
        </ScrollArea>
        <Stack gap={4} pt="xs" style={{ borderTop: '1px solid var(--mantine-color-gray-3)' }}>
          <Group gap={6} align="flex-end" wrap="nowrap">
            <Textarea style={{ flex: 1 }} autosize minRows={1} maxRows={5} placeholder="מה תרצה לדעת? (Enter שולח)" value={q} disabled={busy}
              onChange={(e) => setQ(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }} />
            <Button color="violet" loading={busy} disabled={!q.trim()} onClick={() => ask()} leftSection={<IconDatabaseSearch size={16} />}>שאל</Button>
          </Group>
          {turns.length > 0 && (
            <Group justify="space-between">
              <Text size="xs" c="dimmed">שאלות המשך מבינות את מה שנשאל קודם.</Text>
              <Tooltip label="שיחה חדשה"><ActionIcon variant="subtle" color="gray" size="sm" disabled={busy} onClick={() => setTurns([])} aria-label="שיחה חדשה"><IconRefresh size={14} /></ActionIcon></Tooltip>
            </Group>
          )}
        </Stack>
      </Drawer>
    </>
  );
}

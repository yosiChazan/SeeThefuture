import { ActionIcon, Box, CloseButton, Group, NumberInput, Paper, SegmentedControl, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core';
import { IconArrowsExchange, IconCheck, IconCopy } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useEffect, useRef, useState } from 'react';
import { convert, parseAmount, type Rates } from '../lib/fx';
import { CURRENCIES, CURRENCY_SIGN, date } from '../lib/format';
import { must, supabase } from '../lib/supabase';
import type { Currency } from '../lib/types';

// The currency calculator on every screen (decision 338): a tab on the edge of the screen, under
// the AI tab, pulls out a small calculator; marking a number anywhere on the page offers to convert
// it. The rates are the official daily ones the database fetches from the NBU (app.fx_rates), the
// same table the rest of the system uses. It only shows numbers: nothing is converted in the ledger.
interface Row { base: Currency; rate: number; rate_date: string; source: string }

function useRates() {
  return useQuery({
    queryKey: ['latest_fx_rates'],
    queryFn: async () => must(await supabase.rpc('latest_fx_rates')) as Row[],
    staleTime: 30 * 60_000,
  });
}

const fmt = (n: number) => new Intl.NumberFormat('he-IL', { maximumFractionDigits: Math.abs(n) < 10 ? 4 : 2 }).format(n);

function Result({ amount, from, to, rates }: { amount: number; from: Currency; to: Currency; rates: Rates }) {
  const [copied, setCopied] = useState(false);
  const v = convert(amount, from, to, rates);
  const one = convert(1, from, to, rates);
  return (
    <Group justify="space-between" wrap="nowrap" gap={4}>
      <Box>
        <Text size="md" fw={600} dir="ltr" style={{ textAlign: 'right' }}>{v === null ? 'אין שער' : `${fmt(v)} ${CURRENCY_SIGN[to]}`}</Text>
        {one !== null && <Text size="xs" c="dimmed" dir="ltr" style={{ textAlign: 'right' }}>1 {CURRENCY_SIGN[from]} = {fmt(one)} {CURRENCY_SIGN[to]}</Text>}
      </Box>
      {v !== null && (
        <Tooltip label={copied ? 'הועתק' : 'העתקת המספר'}>
          <ActionIcon variant="subtle" color={copied ? 'teal' : 'gray'} aria-label="העתקה"
            onClick={() => { navigator.clipboard?.writeText(String(Math.round(v * 100) / 100)); setCopied(true); setTimeout(() => setCopied(false), 1200); }}>
            {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          </ActionIcon>
        </Tooltip>
      )}
    </Group>
  );
}

export function FxCalc() {
  const [opened, setOpened] = useState(false);
  const [amount, setAmount] = useState<number | string>(100);
  const [from, setFrom] = useState<Currency>('USD');
  const [offer, setOffer] = useState<{ x: number; y: number; amount: number; currency: Currency | null } | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const q = useRates();

  const rates: Rates = Object.fromEntries((q.data ?? []).map((r) => [r.base, Number(r.rate)]));
  const dates = (q.data ?? []).map((r) => r.rate_date).sort();
  const newest = dates[dates.length - 1], oldest = dates[0];
  const stale = !!oldest && dayjs().diff(dayjs(oldest), 'day') > 3;
  const manual = (q.data ?? []).some((r) => r.source !== 'NBU');

  // Marking a number on the page shows a small button beside it.
  useEffect(() => {
    function onUp(e: MouseEvent | KeyboardEvent) {
      if (panel.current?.contains(e.target as Node)) return;
      setTimeout(() => {
        const sel = window.getSelection();
        const p = sel && !sel.isCollapsed ? parseAmount(sel.toString()) : null;
        if (!sel || !p || p.amount === 0) { setOffer(null); return; }
        const r = sel.getRangeAt(0).getBoundingClientRect();
        setOffer({ x: r.left + r.width / 2, y: r.bottom + 6, ...p });
      }, 0);
    }
    const hide = () => setOffer(null);
    document.addEventListener('mouseup', onUp);
    document.addEventListener('keyup', onUp);
    window.addEventListener('scroll', hide, true);
    return () => { document.removeEventListener('mouseup', onUp); document.removeEventListener('keyup', onUp); window.removeEventListener('scroll', hide, true); };
  }, []);

  function take() {
    if (!offer) return;
    setAmount(Math.abs(offer.amount));
    if (offer.currency) setFrom(offer.currency);
    setOpened(true); setOffer(null);
    q.refetch();
  }

  const n = typeof amount === 'number' ? amount : Number(amount);

  return (
    <>
      {offer && (
        <Paper shadow="md" radius="xl" withBorder p={0}
          style={{ position: 'fixed', left: Math.max(8, Math.min(offer.x - 50, window.innerWidth - 120)), top: Math.min(offer.y, window.innerHeight - 40), zIndex: 400 }}>
          <UnstyledButton onMouseDown={(e) => e.preventDefault()} onClick={take} px="sm" py={4}>
            <Group gap={4} wrap="nowrap">
              <IconArrowsExchange size={14} color="var(--mantine-color-teal-7)" />
              <Text size="xs" fw={600} c="teal.8">המרה{offer.currency ? ` מ-${CURRENCY_SIGN[offer.currency]}` : ''}</Text>
            </Group>
          </UnstyledButton>
        </Paper>
      )}
      {!opened && (
        <Tooltip label="מחשבון המרת מטבעות לפי השער היומי" position="right">
          <UnstyledButton onClick={() => { setOpened(true); q.refetch(); }} aria-label="מחשבון המרות"
            style={{ position: 'fixed', left: 0, top: '68%', zIndex: 150, background: 'var(--mantine-color-teal-7)', color: 'white',
              borderRadius: '0 8px 8px 0', padding: '12px 6px', boxShadow: 'var(--mantine-shadow-md)', writingMode: 'vertical-rl' }}>
            <Group gap={6} wrap="nowrap" style={{ writingMode: 'vertical-rl' }}>
              <IconArrowsExchange size={16} style={{ transform: 'rotate(90deg)' }} />
              <Text size="sm" fw={600} c="white">המרת מטבע</Text>
            </Group>
          </UnstyledButton>
        </Tooltip>
      )}
      {opened && (
        <Paper ref={panel} shadow="xl" withBorder radius="md" p="sm" w={320}
          style={{ position: 'fixed', left: 12, bottom: 16, zIndex: 180, maxHeight: 'calc(100vh - 32px)', overflowY: 'auto' }}>
          <Stack gap="xs">
            <Group justify="space-between">
              <Group gap={6}><IconArrowsExchange size={18} color="var(--mantine-color-teal-7)" /><Text fw={700}>המרת מטבע</Text></Group>
              <CloseButton onClick={() => setOpened(false)} aria-label="סגירה" />
            </Group>
            <NumberInput value={amount} onChange={setAmount} thousandSeparator="," decimalScale={2} min={0} size="md" dir="ltr" aria-label="סכום"
              rightSection={<Text size="sm" c="dimmed">{CURRENCY_SIGN[from]}</Text>} />
            <SegmentedControl fullWidth size="xs" value={from} onChange={(v) => setFrom(v as Currency)}
              data={CURRENCIES.map((c) => ({ value: c, label: `${CURRENCY_SIGN[c]} ${c}` }))} />
            {q.isLoading ? <Text size="sm" c="dimmed">טוען שערים…</Text>
              : q.error ? <Text size="sm" c="red">השערים לא נטענו: {(q.error as Error).message}</Text>
              : !q.data?.length ? <Text size="sm" c="orange.8">אין עדיין שערים במערכת. הם נמשכים כל בוקר מבנק אוקראינה.</Text>
              : (
                <Stack gap={6}>
                  {CURRENCIES.filter((c) => c !== from).map((c) => <Result key={c} amount={Number.isFinite(n) ? n : 0} from={from} to={c} rates={rates} />)}
                </Stack>
              )}
            {newest && (
              <Text size="xs" c={stale ? 'orange.8' : 'dimmed'}>
                השער הרשמי של בנק אוקראינה (NBU) ליום {date(newest)}{oldest !== newest ? ` (חלק מהמטבעות מ-${date(oldest)})` : ''}{manual ? ', חלקו הוזן ידנית' : ''}.
                {stale ? ' השערים לא התעדכנו כמה ימים.' : ''} לחישוב בלבד: שום דבר לא מומר בחשבונות.
              </Text>
            )}
            <Text size="xs" c="dimmed">טיפ: מסמנים מספר בכל מקום במסך ולוחצים "המרה".</Text>
          </Stack>
        </Paper>
      )}
    </>
  );
}

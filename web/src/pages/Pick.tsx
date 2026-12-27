import { Alert, Badge, Box, Button, Group, Loader, Paper, Stack, Text, TextInput, Title, UnstyledButton } from '@mantine/core';
import { IconCheck, IconSearch } from '@tabler/icons-react';
import { useEffect, useMemo, useState } from 'react';

// The team bot's search window (decision 312), opened from the bot's "חיפוש לקוח" button in
// WhatsApp. No sign-in: the link carries a personal token, good for 30 minutes and for that
// member's waiting lines only. All clients and apartments arrive at once, so the list narrows as
// you type, in the page; one tap on an apartment (or "general, for the client") files the lines.

type Pair = { party_id: string; party_name: string; property_id: string; short_code: string | null; label: string; city: string; country_code: string };
type Data = { name: string; lines: { id: string; created_at: string; body: string | null; media_kind: string | null }[]; pairs: Pair[]; recent: string[] };

const API = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/whatsapp-webhook`;
const norm = (s: string) => s.toLowerCase().replace(/["'׳״`.,\-–]/g, ' ').replace(/\s+/g, ' ').trim();
const aptTitle = (p: Pair) => (p.short_code ? `${p.short_code} · ${p.label}` : p.label);

export function Pick() {
  const token = new URLSearchParams(window.location.search).get('t') ?? '';
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [client, setClient] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ client: string; where: string; count: number } | null>(null);

  useEffect(() => {
    fetch(`${API}?pick=${encodeURIComponent(token)}`)
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(r.status === 410 ? 'expired' : j.error ?? 'failed'); setData(j); })
      .catch((e: Error) => setError(e.message));
  }, [token]);

  const clients = useMemo(() => {
    const m = new Map<string, { id: string; name: string; apts: Pair[] }>();
    for (const p of data?.pairs ?? []) {
      const c = m.get(p.party_id) ?? { id: p.party_id, name: p.party_name, apts: [] };
      c.apts.push(p);
      m.set(p.party_id, c);
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name, 'he'));
  }, [data]);

  const words = norm(q).split(' ').filter(Boolean);
  const hit = (s: string) => words.every((w) => norm(s).includes(w));
  const matches = words.length ? clients.filter((c) => hit(c.name) || c.apts.some((a) => hit(`${a.short_code ?? ''} ${a.label}`))) : [];
  const recent = (data?.recent ?? []).map((id) => data?.pairs.find((p) => p.property_id === id)).filter(Boolean) as Pair[];
  const chosen = clients.find((c) => c.id === client) ?? null;

  const save = async (party_id: string, property_id: string | null) => {
    setBusy(true);
    try {
      const r = await fetch(`${API}?pick=${encodeURIComponent(token)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ party_id, property_id }) });
      const j = await r.json();
      if (!r.ok) throw new Error(r.status === 410 ? 'expired' : j.error ?? 'failed');
      setDone({ client: j.client ?? '', where: j.where ?? '', count: j.count ?? 0 });
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };

  const row = (title: string, sub: string, onClick: () => void, key: string) => (
    <UnstyledButton key={key} onClick={onClick} disabled={busy} style={{ display: 'block', width: '100%', padding: '12px 14px', borderBottom: '1px solid #e9ecef', minHeight: 52 }}>
      <Text fw={600} size="md">{title}</Text>
      {sub && <Text size="sm" c="dimmed">{sub}</Text>}
    </UnstyledButton>
  );

  let body;
  if (error === 'expired') body = <Alert color="orange" title="הקישור פג">הקישור תקף חצי שעה, ורק להודעות שחיכו לשיוך. אפשר לכתוב לבוט הודעה חדשה.</Alert>;
  else if (error) body = <Alert color="red" title="משהו השתבש">{error}</Alert>;
  else if (!data) body = <Group justify="center" mt="xl"><Loader /></Group>;
  else if (done) body = (
    <Paper withBorder p="lg" radius="md" ta="center">
      <IconCheck size={40} color="var(--mantine-color-teal-6)" />
      <Title order={3} mt="xs">נשמר</Title>
      <Text mt={4}>{done.count === 0 ? 'לא הייתה הודעה שממתינה.' : `על ${done.client}, ${done.where}`}</Text>
      <Text size="sm" c="dimmed" mt="md">אפשר לסגור את החלון ולחזור לוואטסאפ.</Text>
    </Paper>
  );
  else if (!data.lines.length) body = <Alert color="gray" title="אין מה לשייך">ההודעות כבר שויכו. אפשר לכתוב לבוט הודעה חדשה.</Alert>;
  else if (chosen) body = (
    <Stack gap="xs">
      <Group justify="space-between"><Title order={4}>{chosen.name}</Title><Button variant="subtle" size="xs" onClick={() => setClient(null)}>חזרה</Button></Group>
      <Paper withBorder radius="md" style={{ overflow: 'hidden' }}>
        {chosen.apts.map((a) => row(aptTitle(a), a.city, () => save(chosen.id, a.property_id), a.property_id))}
        {row('כללי ללקוח', 'נוגע ללקוח ולא לדירה אחת', () => save(chosen.id, null), 'general')}
      </Paper>
    </Stack>
  );
  else body = (
    <Stack gap="sm">
      <TextInput size="md" autoFocus placeholder="שם לקוח, כתובת או קוד דירה" leftSection={<IconSearch size={18} />} value={q} onChange={(e) => setQ(e.currentTarget.value)} />
      {words.length ? (
        <Paper withBorder radius="md" style={{ overflow: 'hidden' }}>
          {matches.slice(0, 40).map((c) => {
            const apts = c.apts.filter((a) => hit(c.name) || hit(`${a.short_code ?? ''} ${a.label}`));
            // One apartment that matches: a tap files it. Otherwise the client's apartments.
            return apts.length === 1 && c.apts.length === 1
              ? row(c.name, aptTitle(apts[0]), () => save(c.id, apts[0].property_id), c.id)
              : row(c.name, c.apts.length === 1 ? aptTitle(c.apts[0]) : `${c.apts.length} דירות`, () => setClient(c.id), c.id);
          })}
          {!matches.length && <Text p="md" c="dimmed">לא נמצא לקוח או דירה</Text>}
        </Paper>
      ) : recent.length ? (
        <>
          <Text size="sm" c="dimmed">דירות שכתבת עליהן לאחרונה</Text>
          <Paper withBorder radius="md" style={{ overflow: 'hidden' }}>
            {recent.map((p) => row(p.party_name, aptTitle(p), () => save(p.party_id, p.property_id), `r${p.property_id}`))}
          </Paper>
        </>
      ) : <Text size="sm" c="dimmed">{clients.length} לקוחות. מתחילים להקליד.</Text>}
    </Stack>
  );

  return (
      <Box dir="rtl" p="md" maw={560} mx="auto" style={{ fontFamily: "Heebo, 'Noto Color Emoji', system-ui, sans-serif" }}>
        <Group gap={6} mb="xs"><Title order={3}>על איזו דירה?</Title>{data && <Badge variant="light">{data.name}</Badge>}</Group>
        {data && !done && data.lines.length > 0 && (
          <Paper withBorder p="xs" radius="md" mb="md" bg="gray.0">
            {data.lines.slice(0, 3).map((l) => <Text key={l.id} size="sm" lineClamp={2} dir="auto">{l.body ?? (l.media_kind === 'image' ? '[תמונה]' : '[קובץ]')}</Text>)}
            {data.lines.length > 3 && <Text size="xs" c="dimmed">ועוד {data.lines.length - 3}</Text>}
          </Paper>
        )}
        {body}
      </Box>
  );
}

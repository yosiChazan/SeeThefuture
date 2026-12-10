import { Alert, Button, Checkbox, FileButton, Group, Modal, Paper, Select, SimpleGrid, Stack, Text, Textarea, TextInput, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { notifications } from '@mantine/notifications';
import { IconFileDownload, IconPhoto } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useEffect, useMemo, useState } from 'react';
import { fillAccessXml, parseVisitor, type Person } from '../lib/allianceForm';
import { mrzName } from '../lib/mrz';
import { readPassportPhoto } from '../lib/passportOcr';
import { isCurrentOwnership, propertyTitle } from '../lib/format';
import { savePassport, useProperties } from '../lib/queries';
import { must, supabase } from '../lib/supabase';

// Alliance Palace's access form (decision 273): choose the apartment, the owner's details come
// from his card (name in Latin letters, passport, phone, mail), the visitor's are typed, pasted
// or read from a photo of the passport (its MRZ); the form is filled and downloaded as Word, to sign and send to
// reception@alliancepalace.ge. Nothing of the visitor is stored.
const isAlliance = (project?: string | null) => /allian/i.test(project ?? '');
const empty: Person = { name: '', passport: '', phone: '', email: '' };

export function AllianceAccessForm({ propertyId, onClose }: { propertyId?: string; onClose: () => void }) {
  const properties = useProperties();
  const apartments = useMemo(() => (properties.data ?? []).filter((p) => isAlliance(p.building.project?.name)), [properties.data]);
  const [aptId, setAptId] = useState<string | null>(propertyId ?? null);
  const apt = apartments.find((p) => p.id === aptId) ?? null;
  const owners = (apt?.ownerships ?? []).filter((o) => isCurrentOwnership(o));
  const [ownerId, setOwnerId] = useState<string | null>(null);
  // The first owner, once the apartments are loaded: opened from a property card, the apartment is
  // known before the list arrives, so waiting only for aptId left the owner empty.
  const ownerKey = owners.map((o) => o.party.id).join(',');
  useEffect(() => { setOwnerId((cur) => (cur && owners.some((o) => o.party.id === cur) ? cur : owners[0]?.party.id ?? null)); }, [aptId, ownerKey]);   // eslint-disable-line react-hooks/exhaustive-deps
  const ownerQ = useQuery({
    queryKey: ['alliance-owner', ownerId], enabled: !!ownerId,
    queryFn: async () => {
      const p = must(await supabase.from('parties').select('display_name, first_name, last_name, legal_name, phone, email').eq('id', ownerId!).single()) as { display_name: string; first_name: string | null; last_name: string | null; legal_name: string | null; phone: string | null; email: string | null };
      const id = (await supabase.from('party_identity').select('passport_number').eq('party_id', ownerId!).maybeSingle()).data as { passport_number: string | null } | null;
      return { ...p, passport: id?.passport_number ?? '' };
    },
  });
  const [owner, setOwner] = useState<Person>(empty);
  const [savedPassport, setSavedPassport] = useState('');
  useEffect(() => {
    const o = ownerQ.data;
    if (!o) return;
    const latin = /[A-Za-z]/.test(o.legal_name ?? '') ? o.legal_name! : /[A-Za-z]/.test(o.display_name) ? o.display_name : '';
    setOwner({ name: latin, passport: o.passport, phone: o.phone ?? '', email: (o.email ?? '').split(/[\s,;]+/)[0] ?? '' });
    setSavedPassport(o.passport);
  }, [ownerQ.data]);
  const [visitor, setVisitor] = useState<Person>(empty);
  const [pasted, setPasted] = useState('');
  const [reading, setReading] = useState(false);
  const [tryNo, setTryNo] = useState('');
  const [from, setFrom] = useState<string | null>(dayjs().format('YYYY-MM-DD'));
  const [to, setTo] = useState<string | null>(null);
  const [keepPassport, setKeepPassport] = useState(true);
  const [busy, setBusy] = useState(false);

  const fromText = (t: string) => { const v = parseVisitor(t); setVisitor((x) => ({ ...x, ...v })); if (!v.name && !v.passport) notifications.show({ color: 'orange', message: 'לא זיהיתי שם או דרכון. אפשר להקליד ידנית' }); };
  // A photo of the visitor's passport (decision 273): only its machine-readable zone is read, in
  // the browser; it goes nowhere. The check digits tell a sure reading from a doubtful one.
  async function readPicture(f: File | null) {
    if (!f) return;
    setReading(true);
    try {
      const m = await readPassportPhoto(f, (i, of) => setTryNo(`${i}/${of}`));
      if (!m) { notifications.show({ color: 'orange', autoClose: 8000, message: 'לא מצאתי את שתי שורות הקוד בתחתית הדרכון. כדאי לצלם את עמוד התמונה כולו, ישר ובאור טוב, או להקליד ידנית' }); return; }
      setVisitor((x) => ({ ...x, name: mrzName(m) || x.name, passport: m.passport || x.passport }));
      notifications.show(m.checked
        ? { color: 'teal', message: `נקרא מהדרכון: ${mrzName(m)}, ${m.passport}` }
        : { color: 'orange', autoClose: 10000, message: 'קראתי את הדרכון, אבל ספרות הביקורת לא מתאימות. צריך לבדוק את השם ואת המספר מול הדרכון' });
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setReading(false); setTryNo(''); }
  }

  const period = from && to ? `${dayjs(from).format('DD.MM.YYYY')} - ${dayjs(to).format('DD.MM.YYYY')}` : from ? `from ${dayjs(from).format('DD.MM.YYYY')}` : '';
  async function download() {
    if (!apt) return;
    setBusy(true);
    try {
      const { unzipSync, zipSync, strFromU8, strToU8 } = await import('fflate');
      const z = unzipSync(new Uint8Array(await (await fetch('/forms/alliance-access.docx')).arrayBuffer()));
      z['word/document.xml'] = strToU8(fillAccessXml(strFromU8(z['word/document.xml']), { owner, apartment: apt.unit_no, visitor, period, date: dayjs().format('DD.MM.YYYY') }));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([zipSync(z) as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
      a.download = `Alliance access ${apt.unit_no} - ${visitor.name || 'visitor'}.docx`;
      a.click();
      if (keepPassport && ownerId && owner.passport.trim() && owner.passport.trim() !== savedPassport) {
        await savePassport(ownerId, owner.passport.trim());
        setSavedPassport(owner.passport.trim());
        notifications.show({ color: 'teal', message: 'מספר הדרכון נשמר בכרטיס הלקוח' });
      }
    } catch (e) { notifications.show({ color: 'red', message: (e as Error).message }); } finally { setBusy(false); }
  }

  const personFields = (p: Person, set: (p: Person) => void, contact = true) => (
    <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
      <TextInput size="xs" label="שם (באנגלית)" value={p.name} onChange={(e) => set({ ...p, name: e.currentTarget.value })} dir="ltr" />
      <TextInput size="xs" label="מספר דרכון" value={p.passport} onChange={(e) => set({ ...p, passport: e.currentTarget.value })} dir="ltr" />
      {contact && <TextInput size="xs" label="טלפון" value={p.phone} onChange={(e) => set({ ...p, phone: e.currentTarget.value })} dir="ltr" />}
      {contact && <TextInput size="xs" label="מייל" value={p.email} onChange={(e) => set({ ...p, email: e.currentTarget.value })} dir="ltr" />}
    </SimpleGrid>
  );
  return (
    <Modal opened onClose={onClose} title="טופס כניסה לדירה באליאנס" size="lg">
      <Stack>
        <Select label="הדירה" searchable value={aptId} onChange={setAptId} placeholder="בחירת דירה באליאנס"
          data={apartments.map((p) => ({ value: p.id, label: `${propertyTitle(p)} · ${p.ownerships.filter((o) => isCurrentOwnership(o)).map((o) => o.party.display_name).join(', ') || 'ללא בעלים'}` }))} />
        {apt && <>
          <Paper withBorder p="sm">
            <Group justify="space-between" mb={6}>
              <Title order={6}>הבעלים</Title>
              {owners.length > 1 && <Select size="xs" w={220} value={ownerId} onChange={setOwnerId} data={owners.map((o) => ({ value: o.party.id, label: o.party.display_name }))} allowDeselect={false} />}
            </Group>
            {personFields(owner, setOwner)}
            {owner.passport.trim() !== savedPassport && owner.passport.trim() && <Checkbox size="xs" mt={6} label="לשמור את מספר הדרכון בכרטיס הלקוח" checked={keepPassport} onChange={(e) => setKeepPassport(e.currentTarget.checked)} />}
            {!owner.name && <Text size="xs" c="orange" mt={4}>אין בכרטיס שם באנגלית ("שם בדוחות"). מקלידים כאן.</Text>}
          </Paper>
          <Paper withBorder p="sm">
            <Group justify="space-between" mb={6}>
              <Title order={6}>המבקר</Title>
              <FileButton accept="image/*" onChange={readPicture}>{(props) => <Button {...props} size="compact-xs" variant="light" leftSection={<IconPhoto size={14} />} loading={reading}>קריאה מצילום דרכון</Button>}</FileButton>
            </Group>
            {reading && <Text size="xs" c="dimmed" mb={4}>מחפש את שורות הקוד בתחתית הדרכון… {tryNo}</Text>}
            <Textarea size="xs" autosize minRows={1} placeholder="או להדביק כאן את הפרטים, למשל: Dina Krukovich (passport number: MC 3416811)" value={pasted}
              onChange={(e) => setPasted(e.currentTarget.value)} onBlur={() => pasted.trim() && fromText(pasted)} mb={6} dir="ltr" />
            {personFields(visitor, setVisitor, false)}
          </Paper>
          <Group gap="xs" align="flex-end">
            <DateInput size="xs" label="גישה למפתחות מתאריך" valueFormat="DD.MM.YYYY" value={from} onChange={(d) => setFrom(d ? dayjs(d).format('YYYY-MM-DD') : null)} w={160} />
            <DateInput size="xs" label="עד תאריך" valueFormat="DD.MM.YYYY" clearable value={to} onChange={(d) => setTo(d ? dayjs(d).format('YYYY-MM-DD') : null)} w={160} />
          </Group>
          <Alert color="gray" p="xs"><Text size="xs">הטופס יורד כקובץ Word. הבעלים חותם עליו, מצרפים צילום דרכון, ושולחים ל-reception@alliancepalace.ge. פרטי המבקר לא נשמרים במערכת.</Text></Alert>
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>סגירה</Button>
            <Button leftSection={<IconFileDownload size={16} />} onClick={download} loading={busy} disabled={!visitor.name.trim() || !owner.name.trim()}>הורדת הטופס</Button>
          </Group>
        </>}
      </Stack>
    </Modal>
  );
}

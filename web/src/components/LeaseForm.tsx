import { Alert, Anchor, Button, Group, Modal, NumberInput, Select, SimpleGrid, Text, Textarea } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAccess } from '../lib/access';
import { CURRENCIES, CURRENCY_SIGN, isActiveLease, propertyTitle } from '../lib/format';
import { useContacts, useProperties } from '../lib/queries';
import { supabase } from '../lib/supabase';
import type { Country, Currency, Lease } from '../lib/types';
import { ClientForm } from './ClientForm';

const currencyOptions = CURRENCIES.map((c) => ({ value: c, label: `${c} ${CURRENCY_SIGN[c]}` }));
const toDate = (s: string | null) => (s ? dayjs(s).toDate() : null);
const fromDate = (d: Date | string | null) => (d ? dayjs(d).format('YYYY-MM-DD') : null);

// The usual rent currency of each country, as a starting value for a new lease.
const LOCAL_CURRENCY: Record<Country, Currency> = { UA: 'USD', RO: 'EUR', GE: 'USD', GR: 'EUR' };

// Adds a lease or edits its terms (SPEC decisions 68 and 234). Leases are never
// deleted (CLAUDE.md); a lease that ended gets an end date. Row-level security
// decides whether the save is allowed. A new lease opens its card afterwards,
// where the signed contract is uploaded.
//
// `lease`: edit that lease. Without it a new lease is added, on `propertyId` when
// given (from the property card), otherwise on a property chosen in the form.
export function LeaseForm({ lease, propertyId, opened, onClose }: { lease?: Lease; propertyId?: string; opened: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const access = useAccess();
  const contacts = useContacts();
  const isNew = !lease;
  const properties = useProperties();
  const [addingTenant, setAddingTenant] = useState(false);
  const [extraTenant, setExtraTenant] = useState<{ value: string; label: string } | null>(null);
  const tenantOptions = (contacts.data ?? []).map((p) => ({ value: p.id, label: p.display_name }));
  if (lease?.tenant && !tenantOptions.some((o) => o.value === lease.tenant!.id)) tenantOptions.unshift({ value: lease.tenant.id, label: lease.tenant.display_name });
  if (extraTenant && !tenantOptions.some((o) => o.value === extraTenant.value)) tenantOptions.unshift(extraTenant);

  const [v, setV] = useState({
    property_id: lease?.property_id ?? propertyId ?? null as string | null,
    tenant_party_id: lease?.tenant?.id ?? null as string | null,
    start_date: toDate(lease?.start_date ?? null), end_date: toDate(lease?.end_date ?? null),
    rent_amount: lease?.rent_amount ?? null as number | null, rent_currency: lease?.rent_currency ?? null as Currency | null,
    deposit_amount: lease?.deposit_amount ?? null as number | null, collect_day: lease?.collect_day ?? null as number | null,
    notes: lease?.notes ?? '',
  });
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof v>(k: K, x: (typeof v)[K]) => setV((p) => ({ ...p, [k]: x }));
  const endBeforeStart = !!v.start_date && !!v.end_date && v.end_date < v.start_date;

  // Properties the user may add a lease to (the editor role in the property's country).
  const propertyOptions = useMemo(() => (properties.data ?? [])
    .filter((p) => access.canEdit(p.country_code))
    .map((p) => ({ value: p.id, label: `${propertyTitle(p)} · ${p.building.city.name_he}` }))
    .sort((a, b) => a.label.localeCompare(b.label, 'he')), [properties.data, access]);
  const property = (properties.data ?? []).find((p) => p.id === v.property_id);
  // A new lease on a property that already has an active one: allowed (a renewal
  // starts before the old one is closed), but shown so it is not a mistake.
  const active = isNew && property ? property.leases.filter((l) => isActiveLease(l)) : [];
  const missing = isNew && (!v.property_id || !v.start_date || v.rent_amount === null || !v.rent_currency);

  function pickProperty(id: string | null) {
    set('property_id', id);
    const p = (properties.data ?? []).find((x) => x.id === id);
    if (p && !v.rent_currency) set('rent_currency', LOCAL_CURRENCY[p.country_code]);
  }

  async function save() {
    setBusy(true);
    const row = {
      tenant_party_id: v.tenant_party_id,
      start_date: fromDate(v.start_date), end_date: fromDate(v.end_date),
      rent_amount: v.rent_amount, rent_currency: v.rent_currency,
      deposit_amount: v.deposit_amount,
      deposit_currency: v.deposit_amount !== null ? (lease?.deposit_currency ?? v.rent_currency) : null,
      collect_day: v.collect_day, notes: v.notes.trim() || null,
    };
    const id = lease?.id ?? crypto.randomUUID();
    const { error } = lease
      ? await supabase.from('leases').update(row).eq('id', lease.id)
      : await supabase.from('leases').insert({ id, property_id: v.property_id, ...row });
    setBusy(false);
    if (error) { notifications.show({ color: 'red', title: isNew ? 'החוזה לא נוסף' : 'השמירה נכשלה', message: error.message }); return; }
    notifications.show({ color: 'teal', message: isNew ? 'החוזה נוסף. אפשר להעלות כאן את החוזה החתום' : 'החוזה נשמר' });
    await qc.invalidateQueries();
    onClose();
    if (isNew) navigate(`/leases/${id}`);
  }

  const num = (x: string | number) => (x === '' ? null : Number(x));
  const title = isNew ? 'חוזה שכירות חדש' : `עריכת חוזה${lease.tenant ? ` · ${lease.tenant.display_name}` : ''}`;
  return (
    <>
      <Modal opened={opened && !addingTenant} onClose={onClose} title={title} size="lg">
        {isNew && (propertyId
          ? <Text size="sm" mb="sm">נכס: <b>{property ? `${propertyTitle(property)} · ${property.building.city.name_he}` : '...'}</b></Text>
          : <Select label="נכס" data={propertyOptions} value={v.property_id} onChange={pickProperty} required
              searchable nothingFoundMessage="לא נמצא נכס" placeholder="בחירת נכס" mb="sm" />)}
        {active.length > 0 && (
          <Alert color="orange" variant="light" mb="sm">
            לנכס כבר יש חוזה פעיל{active[0].tenant ? ` (${active[0].tenant.display_name})` : ''}. אם החוזה הקודם הסתיים, כדאי לסגור אותו עם תאריך סיום.
          </Alert>
        )}
        <Group align="flex-end" gap="xs" mb="sm" wrap="nowrap">
          <Select label="שוכר" data={tenantOptions} value={v.tenant_party_id} onChange={(x) => set('tenant_party_id', x)} style={{ flex: 1 }}
            searchable clearable nothingFoundMessage="לא נמצא באנשי הקשר" placeholder="לא ידוע" />
          <Anchor component="button" type="button" size="sm" pb={8} onClick={() => setAddingTenant(true)}>שוכר חדש</Anchor>
        </Group>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <DateInput label="תאריך התחלה" value={v.start_date} onChange={(d) => set('start_date', d ? dayjs(d).toDate() : null)} valueFormat="DD.MM.YYYY" clearable required={isNew} />
          <DateInput label="תאריך סיום" value={v.end_date} onChange={(d) => set('end_date', d ? dayjs(d).toDate() : null)} valueFormat="DD.MM.YYYY" clearable
            error={endBeforeStart ? 'תאריך הסיום לפני ההתחלה' : undefined} />
          <NumberInput label="שכירות חודשית" value={v.rent_amount ?? ''} onChange={(x) => set('rent_amount', num(x))} min={0} thousandSeparator="," required={isNew} />
          <Select label="מטבע" data={currencyOptions} value={v.rent_currency} onChange={(x) => set('rent_currency', x as Currency | null)} clearable required={isNew} />
          <NumberInput label="פיקדון" value={v.deposit_amount ?? ''} onChange={(x) => set('deposit_amount', num(x))} min={0} thousandSeparator="," />
          <NumberInput label="יום גבייה בחודש" value={v.collect_day ?? ''} onChange={(x) => set('collect_day', num(x))} min={1} max={31} />
        </SimpleGrid>
        <Textarea label="הערות" mt="sm" autosize minRows={3} maxRows={10} value={v.notes} onChange={(e) => set('notes', e.currentTarget.value)} />
        <Group justify="flex-end" mt="lg">
          <Button variant="default" onClick={onClose}>ביטול</Button>
          <Button onClick={save} loading={busy} disabled={endBeforeStart || missing}>{isNew ? 'הוספת חוזה' : 'שמירה'}</Button>
        </Group>
      </Modal>
      {addingTenant && (
        <ClientForm contact initialRole="tenant" opened onClose={() => setAddingTenant(false)}
          onAdded={(id) => { setExtraTenant({ value: id, label: 'השוכר החדש' }); set('tenant_party_id', id); }} />
      )}
    </>
  );
}

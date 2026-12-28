import { Alert, Stack, Tabs, Title } from '@mantine/core';
import { useSearchParams } from 'react-router-dom';
import { ResetItai } from '../components/ResetItai';
import { FileCategoriesSettings } from '../components/FileCategoriesSettings';
import { FeeRatesSettings } from '../components/FeeRatesSettings';
import { ManagersSettings } from '../components/ManagersSettings';
import { TxnCategoriesSettings } from '../components/TxnCategoriesSettings';
import { TaskCategoriesSettings } from '../components/TaskCategoriesSettings';
import { PropertyStatusesSettings } from '../components/PropertyStatusesSettings';
import { SplitNames } from '../components/SplitNames';
import { WhatsAppSettings } from '../components/WhatsAppSettings';
import { AiGuidesSettings } from '../components/AiGuidesSettings';
import { AiUsage } from '../components/AiUsage';
import { DropboxSettings } from '../components/DropboxSettings';
import { AgendaPlanSettings } from '../components/AgendaPlanSettings';
import { useAccess } from '../lib/access';

// Admin settings, by topic (decision 283). The open tab is kept in the address (?tab=…), so a
// link opens it and a refresh stays on it.
const TABS = [
  { value: 'connections', label: 'חיבורים' },
  { value: 'ai', label: 'AI' },
  { value: 'properties', label: 'נכסים' },
  { value: 'money', label: 'הכנסות והוצאות' },
  { value: 'clients', label: 'לקוחות ומשימות' },
  { value: 'agenda', label: 'סדר היום' },
  { value: 'maintenance', label: 'תחזוקה' },
] as const;

export function Settings() {
  const access = useAccess();
  const [params, setParams] = useSearchParams();
  // Everyone on staff has their own agenda settings (decision 323); the rest is for admins.
  if (!access.isAdmin) return access.isClient ? <Alert color="gray">ההגדרות פתוחות למנהל מערכת בלבד.</Alert>
    : <Stack><Title order={2}>הגדרות</Title><AgendaPlanSettings /><Alert color="gray">שאר ההגדרות פתוחות למנהל מערכת בלבד.</Alert></Stack>;

  const asked = params.get('tab');
  const tab = TABS.some((t) => t.value === asked) ? asked! : TABS[0].value;
  const choose = (v: string | null) => setParams((p) => { p.set('tab', v ?? TABS[0].value); return p; }, { replace: true });

  return (
    <Stack>
      <Title order={2}>הגדרות</Title>
      <Tabs value={tab} onChange={choose} keepMounted={false}>
        <Tabs.List mb="md" style={{ flexWrap: 'nowrap', overflowX: 'auto' }}>
          {TABS.map((t) => <Tabs.Tab key={t.value} value={t.value} style={{ whiteSpace: 'nowrap' }}>{t.label}</Tabs.Tab>)}
        </Tabs.List>
        <Tabs.Panel value="connections"><Stack>
          <WhatsAppSettings />
          <DropboxSettings />
        </Stack></Tabs.Panel>
        <Tabs.Panel value="ai"><Stack>
          <AiGuidesSettings />
          <AiUsage />
        </Stack></Tabs.Panel>
        <Tabs.Panel value="properties"><Stack>
          <ManagersSettings />
          <PropertyStatusesSettings />
          <FileCategoriesSettings />
          <FeeRatesSettings />
        </Stack></Tabs.Panel>
        <Tabs.Panel value="money"><Stack>
          <TxnCategoriesSettings />
        </Stack></Tabs.Panel>
        <Tabs.Panel value="clients"><Stack>
          <FileCategoriesSettings appliesTo="party" />
          <TaskCategoriesSettings />
          <TaskCategoriesSettings table="task_triggers" />
        </Stack></Tabs.Panel>
        <Tabs.Panel value="agenda"><Stack>
          <AgendaPlanSettings />
        </Stack></Tabs.Panel>
        <Tabs.Panel value="maintenance"><Stack>
          <SplitNames />
          <ResetItai />
        </Stack></Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

import { ActionIcon, AppShell, Badge, Burger, Button, Center, Group, Loader, Image, NavLink, ScrollArea, Stack, Text, Tooltip } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
  IconBuildingCommunity, IconChecklist, IconFileImport, IconFileText, IconHome, IconLogout, IconMessages, IconSettings, IconSignature, IconUserShield, IconUsers, IconChartBar, IconCash, IconListCheck, IconInbox, IconCalendarTime, IconCalendarEvent, IconPictureInPictureOn } from '@tabler/icons-react';
import { useState } from 'react';
import { Navigate, NavLink as RouterLink, Outlet, useLocation } from 'react-router-dom';
import { useAccess } from '../lib/access';
import { COUNTRY_HE } from '../lib/format';
import { WhatsAppHeartbeat } from './WhatsAppHeartbeat';
import { AskAi } from './AskAi';
import { FxCalc } from './FxCalc';
import { AgendaFloatProvider, useAgendaFloat } from './Agenda';
import { supabase } from '../lib/supabase';
import { usePropertyStatuses } from '../lib/usePropertyStatuses';
import { useTxnCategories } from '../lib/txnCategories';

const NAV = [
  { to: '/', label: 'לוח ראשי', icon: IconHome },
  { to: '/agenda', label: 'סדר יום', icon: IconCalendarTime },
  { to: '/calendar', label: 'יומן צוות', icon: IconCalendarEvent },
  { to: '/properties', label: 'נכסים ופרויקטים', icon: IconBuildingCommunity, also: ['/projects'] },
  // One screen with two tabs (decision 283); the item stays lit on a contact too.
  { to: '/clients', label: 'לקוחות ואנשי קשר', icon: IconUsers, also: ['/contacts'] },
  { to: '/leases', label: 'חוזי שכירות', icon: IconSignature },
  { to: '/intake', label: 'קליטת דוחות', icon: IconFileImport },
  { to: '/doc-inbox', label: 'תיבת מסמכים', icon: IconInbox },
  { to: '/completeness', label: 'השלמת פרטים', icon: IconChecklist },
  { to: '/stats', label: 'סטטיסטיקות', icon: IconChartBar },
  { to: '/cash', label: 'קופות', icon: IconCash },
  { to: '/tasks', label: 'משימות/שאלות', icon: IconListCheck },
  { to: '/messages', label: 'הודעות', icon: IconMessages },
];

// Screens from SPEC §6.1 that wait for later stages (§9).
const LATER = [
  { label: 'דוחות חודשיים', icon: IconFileText },
];

// Management sees only the statistics page, with a switch to the whole office site at
// their own (read) access, and back (SPEC decision 98). The choice is kept per browser.
const VIEW_KEY = 'management-view';
const readView = () => { try { return localStorage.getItem(VIEW_KEY) === 'full' ? 'full' : 'stats'; } catch { return 'stats'; } };

// The floating agenda lives with the layout, so it stays open while moving between screens.
export function Layout() {
  return <AgendaFloatProvider><Shell /></AgendaFloatProvider>;
}

function FloatButton() {
  const float = useAgendaFloat();
  if (!float) return null;
  return (
    <Tooltip label={float.isOpen ? 'סגירת סדר היום הצף' : 'סדר היום בחלון צף, מעל כל החלונות'}>
      <ActionIcon variant={float.isOpen ? 'filled' : 'light'} color="violet" onClick={() => (float.isOpen ? float.close() : float.open())} aria-label="סדר יום צף">
        <IconPictureInPictureOn size={18} />
      </ActionIcon>
    </Tooltip>
  );
}

function Shell() {
  const [opened, { toggle, close }] = useDisclosure();
  const access = useAccess();
  const { pathname } = useLocation();
  const [view, setView] = useState<'stats' | 'full'>(readView);
  // The office's property statuses (decision 276); every screen reads their labels. On an error the defaults stay.
  const statuses = usePropertyStatuses();
  // The names of the income and expense categories (decision 301), the same way.
  const txnCats = useTxnCategories();
  const statsOnly = access.isManagement && !access.isAdmin && view === 'stats';
  const switchView = (v: 'stats' | 'full') => { setView(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };
  if (statsOnly && pathname !== '/stats' && pathname !== '/tasks' && pathname !== '/agenda' && pathname !== '/calendar') return <Navigate to="/stats" replace />;
  const role = access.isAdmin ? 'מנהל מערכת' : access.isManagement ? 'הנהלה' : access.countries.map((c) => COUNTRY_HE[c]).join(', ');

  return (
    <AppShell header={{ height: 56 }} navbar={{ width: 230, breakpoint: 'sm', collapsed: { mobile: !opened } }} padding="md">
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group gap="sm">
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" />
            <Image src="/logo-mark.png" w={32} h={32} alt="" />
            <Text fw={700}>See the Future</Text>
            <Text c="dimmed" size="sm" visibleFrom="xs">משרד</Text>
            <Tooltip label={`נבנתה ${new Date(__APP_VERSION__.built).toLocaleString('he-IL')}${__APP_VERSION__.sha ? ` · ${__APP_VERSION__.sha}` : ''}`}>
              <Badge size="sm" variant="light" color="gray">{__APP_VERSION__.pr ? `גרסה ${__APP_VERSION__.pr}` : 'גרסה מקומית'}</Badge>
            </Tooltip>
          </Group>
          <Group gap="xs">
            {access.isManagement && !access.isAdmin && (statsOnly
              ? <Button size="xs" variant="light" onClick={() => switchView('full')}>לאתר המלא</Button>
              : <Button size="xs" variant="light" component={RouterLink} to="/stats" onClick={() => switchView('stats')}>לסטטיסטיקות בלבד</Button>)}
            {!access.isClient && <FloatButton />}
            <Text size="sm">{access.displayName}</Text>
            <Badge variant="light" visibleFrom="xs">{role}</Badge>
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="xs">
        <AppShell.Section grow component={ScrollArea}>
          <Stack gap={2}>
            {(statsOnly ? NAV.filter((n) => n.to === '/stats' || n.to === '/tasks' || n.to === '/agenda' || n.to === '/calendar') : NAV).map((n) => (
              <NavLink key={n.to} component={RouterLink} to={n.to} label={n.label} onClick={close}
                leftSection={<n.icon size={18} />} active={n.to === '/' ? pathname === '/' : pathname.startsWith(n.to) || ('also' in n && !!n.also?.some((a) => pathname.startsWith(a)))} />
            ))}
            {!statsOnly && <Text size="xs" c="dimmed" mt="md" mb={4} px="sm">בשלבים הבאים</Text>}
            {!statsOnly && LATER.map((n) => (
              <Tooltip key={n.label} label="ייבנה בשלב הבא" position="left">
                <NavLink label={n.label} leftSection={<n.icon size={18} />} disabled />
              </Tooltip>
            ))}
          </Stack>
        </AppShell.Section>
        <AppShell.Section>
          {access.isAdmin && (
            <NavLink component={RouterLink} to="/users" label="משתמשים" leftSection={<IconUserShield size={18} />} onClick={close} active={pathname.startsWith('/users')} />
          )}
          {access.isAdmin && (
            <NavLink component={RouterLink} to="/settings" label="הגדרות" leftSection={<IconSettings size={18} />} onClick={close} active={pathname.startsWith('/settings')} />
          )}
          <NavLink label="יציאה" leftSection={<IconLogout size={18} />} onClick={() => supabase.auth.signOut()} />
        </AppShell.Section>
      </AppShell.Navbar>
      <AppShell.Main bg="gray.0">
        <WhatsAppHeartbeat />
        {!access.isClient && <AskAi />}
        {!access.isClient && <FxCalc />}
        {statuses.isLoading || txnCats.isLoading ? <Center p="xl"><Loader /></Center> : <Outlet />}
      </AppShell.Main>
    </AppShell>
  );
}

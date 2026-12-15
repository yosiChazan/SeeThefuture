import { Stack, Tabs, Title } from '@mantine/core';
import { useLocation, useNavigate } from 'react-router-dom';
import { Clients } from './Clients';
import { Contacts } from './Contacts';

// Clients and contacts on one screen with two tabs (SPEC decision 283). Each tab keeps its
// own address (/clients, /contacts), so links, filters and the back button work as before.
export function People() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const tab = pathname.startsWith('/contacts') ? 'contacts' : 'clients';
  return (
    <Stack>
      <Title order={2}>לקוחות ואנשי קשר</Title>
      <Tabs value={tab} onChange={(v) => v && v !== tab && navigate(`/${v}`)} keepMounted={false}>
        <Tabs.List mb="md">
          <Tabs.Tab value="clients">לקוחות</Tabs.Tab>
          <Tabs.Tab value="contacts">אנשי קשר</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="clients"><Clients /></Tabs.Panel>
        <Tabs.Panel value="contacts"><Contacts /></Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

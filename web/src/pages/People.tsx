import { Stack, Tabs, Title } from '@mantine/core';
import { useLocation, useNavigate } from 'react-router-dom';
import { Clients } from './Clients';
import { Contacts } from './Contacts';
import { Projects } from './Projects';

// Clients, contacts and projects on one screen with tabs (SPEC decision 283). Each tab keeps its
// own address (/clients, /contacts, /projects), so links, filters and the back button work as before.
export function People() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const tab = pathname.startsWith('/contacts') ? 'contacts' : pathname.startsWith('/projects') ? 'projects' : 'clients';
  return (
    <Stack>
      <Title order={2}>לקוחות, אנשי קשר ופרויקטים</Title>
      <Tabs value={tab} onChange={(v) => v && v !== tab && navigate(`/${v}`)} keepMounted={false}>
        <Tabs.List mb="md">
          <Tabs.Tab value="clients">לקוחות</Tabs.Tab>
          <Tabs.Tab value="contacts">אנשי קשר</Tabs.Tab>
          <Tabs.Tab value="projects">פרויקטים</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="clients"><Clients /></Tabs.Panel>
        <Tabs.Panel value="contacts"><Contacts /></Tabs.Panel>
        <Tabs.Panel value="projects"><Projects /></Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

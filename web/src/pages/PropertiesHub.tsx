import { Stack, Tabs, Title } from '@mantine/core';
import { useLocation, useNavigate } from 'react-router-dom';
import { Projects } from './Projects';
import { Properties } from './Properties';

// Properties and projects on one screen with two tabs (SPEC decision 283). Each tab keeps its
// own address (/properties, /projects), so links and filters work as before.
export function PropertiesHub() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const tab = pathname.startsWith('/projects') ? 'projects' : 'properties';
  return (
    <Stack>
      <Title order={2}>נכסים ופרויקטים</Title>
      <Tabs value={tab} onChange={(v) => v && v !== tab && navigate(`/${v}`)} keepMounted={false}>
        <Tabs.List mb="md">
          <Tabs.Tab value="properties">נכסים</Tabs.Tab>
          <Tabs.Tab value="projects">פרויקטים</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="properties"><Properties /></Tabs.Panel>
        <Tabs.Panel value="projects"><Projects /></Tabs.Panel>
      </Tabs>
    </Stack>
  );
}

import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthGate } from './auth/AuthGate';
import { Layout } from './components/Layout';
import { ClientCard } from './pages/ClientCard';
import { People } from './pages/People';
import { Completeness } from './pages/Completeness';
import { TaxIdsFromDocs } from './pages/TaxIdsFromDocs';
import { Stats } from './pages/Stats';
import { CashBoxes } from './pages/CashBoxes';
import { Tasks } from './pages/Tasks';
import { Messages } from './pages/Messages';
import { DriveZipImport } from './pages/DriveZipImport';
import { FolderImport } from './pages/FolderImport';
import { DocInbox } from './pages/DocInbox';
import { Dashboard } from './pages/Dashboard';
import { Intake } from './pages/Intake';
import { IntakeBatch } from './pages/IntakeBatch';
import { Leases } from './pages/Leases';
import { LeaseCard } from './pages/LeaseCard';
import { PropertiesHub } from './pages/PropertiesHub';
import { ProjectCard } from './pages/ProjectCard';
import { PropertyCard } from './pages/PropertyCard';
import { DropboxCallback } from './pages/DropboxCallback';
import { Settings } from './pages/Settings';
import { Users } from './pages/Users';
import { Privacy } from './pages/Privacy';
import { Pick } from './pages/Pick';
import { Agenda, AgendaMini } from './pages/Agenda';
import { TeamCalendar } from './pages/TeamCalendar';

// The old address of the team's messages (links the bot sent): now a tab of Messages (decision 322).
function TeamLogRedirect() {
  const q = new URLSearchParams(useLocation().search);
  q.set('tab', 'team');
  return <Navigate to={`/messages?${q}`} replace />;
}

export function App() {
  // The privacy policy is public (decision 180): Meta's reviewers open it without signing in.
  if (window.location.pathname.replace(/\/$/, '') === '/privacy') return <Privacy />;
  // The team bot's search window (decision 312): opened from WhatsApp with a personal link, no sign-in.
  if (window.location.pathname.replace(/\/$/, '') === '/pick') return <Pick />;
  return (
    <AuthGate>
      <BrowserRouter>
        <Routes>
          {/* The agenda alone, for a separate window, an installed app or a phone (decision 294). */}
          <Route path="agenda/mini" element={<AgendaMini />} />
          <Route element={<Layout />}>
            <Route index element={<Dashboard />} />
            <Route path="agenda" element={<Agenda />} />
            <Route path="calendar" element={<TeamCalendar />} />
            <Route path="properties" element={<PropertiesHub />} />
            <Route path="projects" element={<PropertiesHub />} />
            <Route path="projects/:id" element={<ProjectCard />} />
            <Route path="properties/:id" element={<PropertyCard />} />
            <Route path="clients" element={<People />} />
            <Route path="clients/:id" element={<ClientCard />} />
            <Route path="contacts" element={<People />} />
            <Route path="contacts/:id" element={<ClientCard />} />
            <Route path="completeness" element={<Completeness />} />
            <Route path="tax-ids" element={<TaxIdsFromDocs />} />
            <Route path="stats" element={<Stats />} />
            <Route path="cash" element={<CashBoxes />} />
            <Route path="tasks" element={<Tasks />} />
            <Route path="messages" element={<Messages />} />
            <Route path="team-log" element={<TeamLogRedirect />} />
            <Route path="documents-zip" element={<DriveZipImport />} />
            <Route path="folders-import" element={<FolderImport />} />
            <Route path="doc-inbox" element={<DocInbox />} />
            <Route path="leases" element={<Leases />} />
            <Route path="leases/:id" element={<LeaseCard />} />
            <Route path="intake" element={<Intake />} />
            <Route path="intake/:id" element={<IntakeBatch />} />
            <Route path="settings" element={<Settings />} />
            <Route path="users" element={<Users />} />
            <Route path="dropbox" element={<DropboxCallback />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </AuthGate>
  );
}

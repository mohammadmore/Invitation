import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './fonts';
import './index.css';
import ViewerPage from './pages/ViewerPage';
import ErrorBoundary from './ErrorBoundary';
import { decodeSafe } from './lib/browser';
import { appPath } from './lib/paths';

// Guests only download the invitation viewer; the wizard and home page are separate chunks.
const HomePage = lazy(() => import('./pages/HomePage'));
const BuilderPage = lazy(() => import('./pages/BuilderPage'));
const PreviewPage = lazy(() => import('./pages/PreviewPage'));
const RepReportPage = lazy(() => import('./pages/RepReportPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const TicketPage = lazy(() => import('./pages/TicketPage'));
const ClientPage = lazy(() => import('./pages/ClientPage'));
const ReportPage = lazy(() => import('./pages/ReportPage'));
const TeamPage = lazy(() => import('./pages/TeamPage'));
const CheckinPage = lazy(() => import('./pages/CheckinPage'));

function Router() {
  const path = appPath();
  let m: RegExpMatchArray | null;
  if (path === 'builder') return <BuilderPage />;
  if (path === 'settings') return <SettingsPage />;
  if (path === 'team') return <TeamPage />;
  if ((m = path.match(/^client\/([^/]+)$/))) return <ClientPage id={decodeSafe(m[1]).toLowerCase()} />;
  if ((m = path.match(/^report\/([^/]+)$/))) return <ReportPage id={decodeSafe(m[1]).toLowerCase()} />;
  if ((m = path.match(/^builder\/([^/]+)$/))) return <BuilderPage recordId={decodeSafe(m[1]).toLowerCase()} />;
  if ((m = path.match(/^preview\/([^/]+)$/))) return <PreviewPage id={decodeSafe(m[1]).toLowerCase()} />;
  if ((m = path.match(/^checkin\/([^/]+)$/))) return <CheckinPage id={decodeSafe(m[1]).toLowerCase()} />;
  if ((m = path.match(/^([^/]+)\/t\/([^/]+)$/))) return <TicketPage slug={decodeSafe(m[1]).toLowerCase()} code={decodeSafe(m[2]).toUpperCase()} />;
  if ((m = path.match(/^rep\/([^/]+)$/))) return <RepReportPage id={decodeSafe(m[1]).toLowerCase()} />;
  if ((m = path.match(/^([^/]+)$/))) return <ViewerPage slug={decodeSafe(m[1]).toLowerCase()} />;
  if ((m = path.match(/^([^/]+)\/([^/]+)$/))) return <ViewerPage slug={decodeSafe(m[1]).toLowerCase()} code={decodeSafe(m[2]).toLowerCase()} />;
  return <HomePage />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <Suspense fallback={null}>
        <Router />
      </Suspense>
    </ErrorBoundary>
  </StrictMode>,
);

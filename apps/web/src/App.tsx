import { DraftNavigation, useGuardedExit } from './hooks/useDraftGuard';
import { createBrowserRouter, RouterProvider, Routes, Route, Link, Navigate, useLocation } from 'react-router-dom';
import { useDocumentTitle } from './hooks/useDocumentTitle';
import { Menu, X, Activity, Store, FileStack, LayoutPanelTop, Settings, Puzzle, UserRound, Beaker, UsersRound, LogOut, BarChart3, Bug, Tags, type LucideIcon } from 'lucide-react';
import { useDebugMode } from './hooks/useDebugMode';
import React from 'react';
import Login from './pages/Login';
// Every other page is route-level code-split: each pulls its own bundle in on
// first visit instead of all of them loading upfront. FormBuilder and
// CompositionBuilder in particular drag in react-form-builder2 (draft-js,
// react-datepicker, react-select, ...), which was most of the single ~2.3MB
// startup chunk this app used to ship for every route, including the ones
// nobody but a form designer ever opens.
const Dashboard = React.lazy(() => import('./pages/Dashboard'));
const LiveForms = React.lazy(() => import('./pages/LiveForms'));
const PatientLink = React.lazy(() => import('./pages/PatientLink'));
const Templates = React.lazy(() => import('./pages/Templates'));
const FormBuilder = React.lazy(() => import('./pages/FormBuilder'));
const Hub = React.lazy(() => import('./pages/Hub'));
const FormExport = React.lazy(() => import('./pages/FormExport'));
const SessionRuntime = React.lazy(() => import('./pages/SessionRuntime'));
const Config = React.lazy(() => import('./pages/Config'));
const Plugins = React.lazy(() => import('./pages/Plugins'));
const FunctionsAdmin = React.lazy(() => import('./pages/FunctionsAdmin'));
const WidgetsAdmin = React.lazy(() => import('./pages/WidgetsAdmin'));
const TerminologyAdmin = React.lazy(() => import('./pages/TerminologyAdmin'));
const UsersAdmin = React.lazy(() => import('./pages/UsersAdmin'));
const LiveForm = React.lazy(() => import('./pages/LiveForm'));
const CompositionBuilder = React.lazy(() => import('./pages/CompositionBuilder'));
const CompositionRuntimeRoute = React.lazy(() => import('./pages/CompositionRuntimeRoute'));
const PatientList = React.lazy(() => import('./pages/patients/PatientList'));
const PatientDetail = React.lazy(() => import('./pages/patients/PatientDetail'));
import { FrontendPluginProvider } from './components/FrontendPluginRegistry';
import type { FrontendPluginRegistration } from 'plugin-api';
import { loadFrontendPluginRegistrations } from './plugins/frontendPluginCatalog';
import { activateCompositionDataCacheScope, clearCompositionDataCache, compositionSessionScope, purgeLegacyCompositionDataCache } from './integration/compositionDataCache';
import { API_BASE_URL } from './integration/apiBaseUrl';
import './App.css';

type AuthState = { loading: boolean; authenticated: boolean; mode: 'local' | 'hip' | 'disabled-development-only'; user?: { id: string; displayName: string; authSource: string; email?: string }; roles: string[]; permissions: string[]; reload: () => Promise<void> };
const AuthStateContext = React.createContext<AuthState | null>(null);
function useAuth(): AuthState { const state = React.useContext(AuthStateContext); if (!state) throw new Error('Auth state unavailable'); return state; }
function Can({ permission, children }: { permission: string; children: React.ReactNode }) { return useAuth().permissions.includes(permission) ? <>{children}</> : null; }
function Protected({ permission, children }: { permission: string; children: React.ReactNode }) { return useAuth().permissions.includes(permission) ? <>{children}</> : <Navigate to="/" replace />; }
// Exported so a page that embeds another routed page's component directly
// (e.g. PatientDetail embedding CompositionRuntime for the Klinisches-
// Cockpit tab) can check the same permission the standalone route enforces
// via <Protected> - gating whether to show that content at all, rather
// than rendering it and having <Protected>'s own <Navigate> yank the whole
// app away from a page it's merely embedded in. AuthStateContext/AuthState
// are exported too so a component test can wrap its render in a mock
// provider instead of hitting useAuth()'s "Auth state unavailable" throw.
export { useAuth, AuthStateContext };
export type { AuthState };

function AuthGate({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<Omit<AuthState, 'reload'>>({ loading: true, authenticated: false, mode: 'local', roles: [], permissions: [] });
  const reload = React.useCallback(async () => {
    try { const response = await fetch(`${API_BASE_URL}/auth/me`, { credentials: 'include' }); const data = await response.json(); setState({ loading: false, authenticated: Boolean(data.authenticated), mode: data.mode === 'hip' || data.mode === 'disabled-development-only' ? data.mode : 'local', user: data.user || undefined, roles: Array.isArray(data.roles) ? data.roles : [], permissions: Array.isArray(data.permissions) ? data.permissions : [] }); }
    catch { setState((current) => ({ ...current, loading: false })); }
  }, []);
  React.useEffect(() => { void reload(); }, [reload]);
  // The composition-data cache is volatile and belongs to one authenticated
  // session only. A different identity drops every cached clinical row;
  // losing auth clears it outright instead of leaving it available to
  // whoever logs in next in this tab.
  React.useEffect(() => {
    if (state.loading) return;
    if (!state.authenticated) { clearCompositionDataCache(); return; }
    activateCompositionDataCacheScope(compositionSessionScope({ authenticated: state.authenticated, mode: state.mode, user: state.user }));
  }, [state.loading, state.authenticated, state.mode, state.user?.id, state.user?.authSource]);
  if (state.loading) return <div style={{ padding: '2rem' }}>Wird geladen …</div>;
  if (!state.authenticated) return <Login mode={state.mode === 'hip' ? 'hip' : 'local'} onAuthenticated={reload} />;
  return <AuthStateContext.Provider value={{ ...state, reload }}>{children}</AuthStateContext.Provider>;
}

type NavItem = { to: string; label: string; icon: LucideIcon; permission?: string; match: (path: string) => boolean };
type NavGroup = { label: string; items: NavItem[] };
const exact = (to: string) => (path: string) => path === to;
const NAV_GROUPS: NavGroup[] = [
  { label: 'Arbeitsplatz', items: [
    { to: '/', label: 'Live-Formulare', icon: Activity, match: exact('/') },
    { to: '/patients', label: 'Patienten', permission: 'patient.search', icon: UserRound, match: (path) => path.startsWith('/patients') },
  ] },
  { label: 'Studio', items: [
    { to: '/forms', label: 'Formulare', permission: 'form.execute', icon: LayoutPanelTop, match: (path) => path === '/forms' || /^\/forms\/[^/]+\/export/.test(path) },
    { to: '/hub', label: 'OnEHR Hub', icon: Store, permission: 'form.design', match: exact('/hub') },
    { to: '/widgets', label: 'Widgets', icon: BarChart3, permission: 'form.design', match: exact('/widgets') },
  ] },
  { label: 'Ressourcen', items: [
    { to: '/templates', label: 'openEHR-Templates', icon: FileStack, permission: 'form.design', match: exact('/templates') },
    { to: '/functions', label: 'Funktionen & AQL', icon: Beaker, permission: 'form.design', match: exact('/functions') },
    { to: '/terminology', label: 'Terminologien', icon: Tags, permission: 'terminology.manage', match: exact('/terminology') },
  ] },
];
const ADMIN_GROUP: NavGroup = { label: 'Administration', items: [
  { to: '/config', label: 'Einstellungen', icon: Settings, permission: 'system.configure', match: exact('/config') },
  { to: '/plugins', label: 'Plugins', icon: Puzzle, permission: 'plugin.configure', match: exact('/plugins') },
  { to: '/admin/users', label: 'Benutzer', icon: UsersRound, permission: 'user.manage', match: exact('/admin/users') },
] };
/** "Group / Page" for the top bar; routes without a nav entry of their own name their area. */
function breadcrumb(path: string): { group: string; label: string } {
  for (const group of [...NAV_GROUPS, ADMIN_GROUP]) {
    const item = group.items.find((entry) => entry.match(path));
    if (item) return { group: group.label, label: item.label };
  }
  if (/^\/forms\/[^/]+\/export/.test(path)) return { group: 'Studio', label: 'Formulare · Export' };
  if (/^\/forms\/[^/]+\/runtime/.test(path) || path.startsWith('/compositions/')) return { group: 'Arbeitsplatz', label: 'Ausführung' };
  return { group: 'onEHR', label: 'Seite nicht gefunden' };
}
export function NotFound() {
  useDocumentTitle('Seite nicht gefunden');
  return <div className="card" style={{ maxWidth: 560 }}>
    <h1 style={{ marginTop: 0 }}>Diese Seite gibt es nicht</h1>
    <p>Der Link ist unvollständig oder veraltet.</p>
    <Link to="/">Zu den Live-Formularen</Link>
  </div>;
}

function AppContent() {
  const guardedExit = useGuardedExit();
  const location = useLocation(); const auth = useAuth(); const isBuilder = location.pathname.includes('/builder');
  const [compact, setCompact] = React.useState(() => window.matchMedia?.('(max-width: 980px)').matches ?? false);
  const [collapsed, setCollapsed] = React.useState(false);
  const [drawer, setDrawer] = React.useState(false);
  const toggle = React.useRef<HTMLButtonElement>(null);
  const close = React.useRef<HTMLButtonElement>(null);
  const navVisible = compact ? drawer : !collapsed;
  React.useEffect(() => {
    const media = window.matchMedia?.('(max-width: 980px)');
    const resize = () => { setCompact(!!media?.matches); setDrawer(false); };
    media?.addEventListener('change', resize);
    return () => media?.removeEventListener('change', resize);
  }, []);
  React.useEffect(() => setDrawer(false), [location.key]);
  React.useEffect(() => {
    if (!drawer) return;
    close.current?.focus();
    const button = toggle.current;
    return () => button?.focus();
  }, [drawer]);
  const [debugMode, setDebugMode] = useDebugMode();
  // Clears the client-side composition-data cache (see
  // integration/compositionDataCache.ts) on logout - a shared browser
  // profile used by more than one clinician must never surface one user's
  // cached clinical data to the next person who logs in on it.
  const logout = async () => { try { await fetch(`${API_BASE_URL}/auth/logout`, { method: 'POST', credentials: 'include' }); } finally { clearCompositionDataCache(); await auth.reload(); } };
  if (isBuilder || location.pathname.includes('/composition-builder')) return <main style={{ width: '100vw', height: '100vh', overflow: 'auto', padding: 0, margin: 0 }}><React.Suspense fallback={<div style={{ padding: '2rem' }}>Wird geladen …</div>}><Routes><Route path="/forms/:id/builder" element={<Protected permission="form.design"><FormBuilder /></Protected>} /><Route path="/compositions/:id/builder" element={<Protected permission="form.design"><CompositionBuilder /></Protected>} /></Routes></React.Suspense></main>;
  const visible = (item: NavItem) => !item.permission || auth.permissions.includes(item.permission);
  const renderGroup = (group: NavGroup) => {
    const items = group.items.filter(visible);
    if (!items.length) return null;
    return <React.Fragment key={group.label}><div className="sidebar-group-label">{group.label}</div><ul className="sidebar-nav">
      {items.map((item) => <li key={item.to}><Link to={item.to} aria-current={item.match(location.pathname) ? 'page' : undefined} className={item.match(location.pathname) ? 'active' : ''}><item.icon size={17} /><span>{item.label}</span></Link></li>)}
    </ul></React.Fragment>;
  };
  const crumb = breadcrumb(location.pathname);
  const initials = (auth.user?.displayName || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('');
  return <div className="app-container">{drawer && <div className="nav-shade" onClick={() => setDrawer(false)} />}
  <nav id="main-nav" hidden={!navVisible} onKeyDown={e => { if (e.key === 'Escape') setDrawer(false); }}
    onClick={e => { if ((e.target as Element).closest('a')) setDrawer(false); }} className="sidebar" aria-label="Hauptnavigation">{compact && <button className="nav-switch" ref={close} aria-label="Navigation schließen" onClick={() => setDrawer(false)}><X size={20}/></button>}<div className="sidebar-header"><img src="/onehr-logo.png" alt="OnEHR" style={{ width: '100%', maxWidth: 176, height: 'auto' }} /></div>
    {NAV_GROUPS.map(renderGroup)}
    <div className="sidebar-bottom">
      {renderGroup(ADMIN_GROUP)}
      <Can permission="system.configure">
        <label className={`sidebar-item${debugMode ? ' is-on' : ''}`} title="Zeigt rohe FHIR/openEHR-Aufrufprotokolle pro Patient (Tab „Debug“) zum Download, z.B. für Bruno.">
          <Bug size={17} />
          <span style={{ flex: 1 }}>Debug-Modus</span>
          <input type="checkbox" checked={debugMode} onChange={(event) => setDebugMode(event.target.checked)} />
        </label>
      </Can>
      <div className="sidebar-profile">
        <span className="sidebar-avatar" aria-hidden="true">{initials}</span>
        <span className="sidebar-profile-text"><strong>{auth.user?.displayName}</strong><small>{auth.roles[0] ? auth.roles[0].charAt(0).toUpperCase() + auth.roles[0].slice(1).toLowerCase() : (auth.mode === 'hip' ? 'HIP-Login' : 'Lokal')}</small></span>
        <button className="sidebar-logout" title="Abmelden" aria-label="Abmelden" onClick={() => guardedExit ? guardedExit(logout) : void logout()}><LogOut size={16} /></button>
      </div>
    </div></nav>
  <div className="app-main" {...(drawer ? { inert: '' } : {})}>
  <header className="app-topbar"><button type="button" ref={toggle} className="nav-switch" aria-label={navVisible ? 'Navigation ausblenden' : 'Navigation öffnen'} aria-expanded={navVisible} aria-controls="main-nav" onClick={() => compact ? setDrawer(true) : setCollapsed(!collapsed)}><Menu size={19}/></button><div className="app-crumb">{crumb.group} / <b>{crumb.label}</b></div><div className="app-topbar-actions">{debugMode && <span className="app-env is-debug">Debug aktiv</span>}<span className="app-env">{auth.mode === 'hip' ? 'HIP' : 'Lokal'}</span></div></header>
  <main className="main-content"><React.Suspense fallback={<div style={{ padding: '2rem' }}>Wird geladen …</div>}><Routes><Route path="/" element={<LiveForms />} /><Route path="/forms" element={<Dashboard />} /><Route path="/hub" element={<Protected permission="form.design"><Hub /></Protected>} /><Route path="/templates" element={<Protected permission="form.design"><Templates /></Protected>} /><Route path="/patients" element={<Protected permission="patient.search"><PatientList /></Protected>} /><Route path="/patients/:id" element={<Protected permission="patient.read"><PatientDetail /></Protected>} /><Route path="/config" element={<Protected permission="system.configure"><Config /></Protected>} /><Route path="/plugins" element={<Protected permission="plugin.configure"><Plugins /></Protected>} /><Route path="/functions" element={<Protected permission="form.design"><FunctionsAdmin /></Protected>} /><Route path="/widgets" element={<Protected permission="form.design"><WidgetsAdmin /></Protected>} /><Route path="/terminology" element={<Protected permission="terminology.manage"><TerminologyAdmin /></Protected>} /><Route path="/admin/users" element={<Protected permission="user.manage"><UsersAdmin /></Protected>} /><Route path="/forms/:id/export" element={<Protected permission="form.design"><FormExport /></Protected>} /><Route path="/forms/:id/runtime" element={<SessionRuntime />} /><Route path="/compositions/:id" element={<Protected permission="form.execute"><CompositionRuntimeRoute /></Protected>} /><Route path="*" element={<NotFound />} /></Routes></React.Suspense></main></div></div>;
}
function AppRoutes() { const [frontendPlugins, setFrontendPlugins] = React.useState<FrontendPluginRegistration[]>([]); React.useEffect(() => { purgeLegacyCompositionDataCache(); }, []); React.useEffect(() => { void loadFrontendPluginRegistrations().then(setFrontendPlugins).catch((error: unknown) => console.error('[PLUGIN] Failed to load frontend plugins', error)); }, []); return <DraftNavigation><FrontendPluginProvider plugins={frontendPlugins}><Routes><Route path="/p/:token" element={<React.Suspense fallback={<div style={{ padding: '2rem' }}>Wird geladen …</div>}><PatientLink /></React.Suspense>} /><Route path="*" element={<AuthGate><React.Suspense fallback={<div style={{ padding: '2rem' }}>Wird geladen …</div>}><Routes><Route path="/live/:parentId" element={<LiveForm />} /><Route path="/embed/forms/:parentId" element={<LiveForm />} /><Route path="*" element={<AppContent />} /></Routes></React.Suspense></AuthGate>} /></Routes></FrontendPluginProvider></DraftNavigation>; }
let router: ReturnType<typeof createBrowserRouter> | undefined;
export default function App() {
  router ??= createBrowserRouter([{ path: '*', element: <AppRoutes /> }]);
  return <RouterProvider router={router} />;
}

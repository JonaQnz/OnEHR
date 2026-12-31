import { t } from 'core';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Login from '../pages/Login';
import { activateCompositionDataCacheScope, clearCompositionDataCache, compositionSessionScope } from '../integration/compositionDataCache';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { onSessionEnd } from '../integration/sessionFetch';
import { AuthStateContext, type AuthState } from './authState';

type Known = Omit<AuthState, 'reload' | 'loading'>;
const UNREACHABLE = t('Der Server ist nicht erreichbar. Bitte die Verbindung prüfen.');

async function whoIsSignedIn(): Promise<Known> {
  const response = await fetch(`${API_BASE_URL}/auth/me`, { credentials: 'include' });
  if (!response.ok) throw new Error(UNREACHABLE);
  const data = await response.json();
  return {
    authenticated: Boolean(data.authenticated),
    mode: data.mode === 'platform' || data.mode === 'disabled-development-only' ? data.mode : 'local',
    user: data.user || undefined,
    roles: Array.isArray(data.roles) ? data.roles : [],
    permissions: Array.isArray(data.permissions) ? data.permissions : [],
    ...(data.demo === true ? { demo: true } : {}),
  };
}

/** Covers everything, also an open dialog, so nobody reads on while the session is over. */
function SignInAgain({ mode, name, onAuthenticated }: { mode: 'local' | 'platform'; name?: string; onAuthenticated: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const show = () => { if (!dialog.current?.open) dialog.current?.showModal?.(); };
  useLayoutEffect(show, []);
  // The browser tab may name a patient.
  useEffect(() => {
    const before = document.title;
    document.title = t('Anmelden · OnEHR');
    return () => { document.title = before; };
  }, []);
  return <dialog ref={dialog} aria-label={t('Erneut anmelden')} onCancel={(event) => event.preventDefault()} onClose={show}
    style={{ width: '100vw', height: '100vh', maxWidth: 'none', maxHeight: 'none', margin: 0, padding: 0, border: 0, background: 'var(--bg-body)' }}>
    <Login mode={mode} onAuthenticated={onAuthenticated} title={t('Bitte erneut anmelden')}
      note={<>{t('Ihre Anmeldung ist abgelaufen.')} {name ? <>{t('Melden Sie sich als')} <strong>{name}</strong> {t('an, dann')}</> : t('Danach')} {t('geht es an derselben Stelle weiter, Ihre Eingaben bleiben erhalten. Meldet sich jemand anderes an, gehen nicht gespeicherte Eingaben verloren.')}</>} />
  </dialog>;
}

export default function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<Known>();
  const [unreachable, setUnreachable] = useState(false);
  const [ended, setEnded] = useState(false);
  const signedIn = useRef<Known | undefined>(undefined);
  const waiting = useRef<((sameUser: boolean) => void)[]>([]);

  const take = useCallback((next: Known) => {
    const sameUser = next.authenticated && next.user?.id === signedIn.current?.user?.id;
    signedIn.current = next.authenticated ? next : undefined;
    setState(next); setUnreachable(false); setEnded(false);
    for (const answer of waiting.current.splice(0)) answer(sameUser);
  }, []);
  const reload = useCallback(async () => {
    try { take(await whoIsSignedIn()); } catch { setUnreachable(true); }
  }, [take]);
  const signedInAgain = useCallback(async () => { take(await whoIsSignedIn()); }, [take]);

  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => onSessionEnd(() => {
    if (!signedIn.current) return Promise.resolve(false);
    setEnded(true);
    return new Promise<boolean>((resolve) => { waiting.current.push(resolve); });
  }), []);
  // The composition-data cache is volatile and belongs to one authenticated
  // session only. A different identity drops every cached clinical row;
  // losing auth clears it outright instead of leaving it available to
  // whoever logs in next in this tab.
  useEffect(() => {
    if (!state) return;
    if (!state.authenticated) { clearCompositionDataCache(); return; }
    activateCompositionDataCacheScope(compositionSessionScope({ authenticated: state.authenticated, mode: state.mode, user: state.user }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only who it is matters
  }, [state?.authenticated, state?.mode, state?.user?.id, state?.user?.authSource]);

  // Not the sign-in page: the person may well be signed in, there is just nobody to ask.
  // After a failed sign-out this also takes the patient off the screen.
  if (unreachable) return <div role="alert" className="card" style={{ maxWidth: 560, margin: '3rem auto' }}>
    <h1 style={{ marginTop: 0, fontSize: '1.35rem' }}>{t('onEHR antwortet nicht')}</h1>
    <p>{UNREACHABLE}</p>
    <button type="button" className="btn btn-primary" onClick={() => void reload()}>{t('Erneut versuchen')}</button>
  </div>;
  if (!state) return <div style={{ padding: '2rem' }}>{t('Wird geladen …')}</div>;
  const mode = state.mode === 'platform' ? 'platform' : 'local';
  if (!state.authenticated) return <Login mode={mode} onAuthenticated={reload} />;
  return <AuthStateContext.Provider value={{ ...state, loading: false, reload }}>
    {/* Someone else starts afresh instead of going on with the first person's entries. */}
    <Fragment key={state.user?.id}>{children}</Fragment>
    {ended && <SignInAgain mode={mode} name={state.user?.displayName} onAuthenticated={signedInAgain} />}
  </AuthStateContext.Provider>;
}

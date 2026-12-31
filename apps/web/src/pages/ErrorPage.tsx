import { t } from 'core';
import { useRouteError } from 'react-router-dom';
import { useDocumentTitle } from '../hooks/useDocumentTitle';

/**
 * A part of the app did not arrive. After an update the parts of the previous
 * version are gone from the server, or the connection failed; the browser does
 * not say which, and each one words it differently.
 */
const NOT_LOADED = /dynamically imported module|importing a module script failed|valid javascript mime type|unable to preload css/i;

/** Shown instead of a page that failed. The browser's console has the details. */
export default function ErrorPage() {
  const error = useRouteError();
  const notLoaded = NOT_LOADED.test(error instanceof Error ? error.message : '');
  const patient = window.location.pathname.startsWith('/p/');
  useDocumentTitle(notLoaded ? t('Bitte neu laden') : t('Fehler'));
  return <main role="alert" className="card" style={{ maxWidth: 560, margin: '3rem auto' }}>
    <h1 style={{ marginTop: 0, fontSize: '1.35rem' }}>{notLoaded ? t('Bitte neu laden') : t('Hier ist etwas schiefgegangen')}</h1>
    <p>{notLoaded ? t('Dieser Teil von onEHR ließ sich nicht laden. Meist gibt es eine neue Version, oder die Verbindung war kurz unterbrochen.')
      : t('Die Seite lässt sich gerade nicht anzeigen. Was schon gespeichert war, ist nicht verloren. Bitte die Seite neu laden.')}</p>
    {!notLoaded && <p>{patient ? t('Hilft das nicht, wenden Sie sich bitte an Ihre Praxis.') : t('Hilft das nicht, wenden Sie sich bitte an die Administration.')}</p>}
    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
      <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>{t('Neu laden')}</button>
      {/* A real page load: whatever failed must not stay in memory. */}
      {!patient && <a className="btn btn-secondary" href="/">{t('Zur Startseite')}</a>}
    </div>
  </main>;
}

import { t } from 'core';
import { useCallback, useEffect, useState } from 'react';
import { API_BASE_URL } from '../../integration/apiBaseUrl';

interface IndexRun {
  state: 'idle' | 'running' | 'done' | 'failed';
  read: number;
  total: number;
  unreadable: number;
  /** In the index now, including the ones known from before. */
  forms: number;
}
const url = `${API_BASE_URL}/config/form-instance-index`;
const POLL_MS = 1000;

/** What onEHR knows about the filled-in forms in EHRbase, and a way to read all of them again. */
export default function FormIndex() {
  const [run, setRun] = useState<IndexRun>();
  const [failed, setFailed] = useState(false);
  const load = useCallback(async (path = '', init: RequestInit = {}) => {
    try {
      const response = await fetch(url + path, { credentials: 'include', ...init });
      if (!response.ok) throw Error();
      setRun(await response.json()); setFailed(false);
    } catch { if (!init.signal?.aborted) setFailed(true); }
  }, []);
  const running = run?.state === 'running';
  useEffect(() => {
    const controller = new AbortController();
    void load('', { signal: controller.signal });
    if (!running) return () => controller.abort();
    const timer = setInterval(() => void load('', { signal: controller.signal }), POLL_MS);
    return () => { clearInterval(timer); controller.abort(); };
  }, [load, running]);

  const known = run && (run.forms === 1 ? t('1 Formular bekannt') : t('{count} Formulare bekannt', { count: run.forms }));
  const unreadable = run && run.unreadable > 0 ? ` ${run.unreadable === 1 ? t('1 Formular ist unvollständig gespeichert und fehlt in der Liste.') : t('{count} Formulare sind unvollständig gespeichert und fehlen in der Liste.', { count: run.unreadable })}` : '';
  const status = failed ? t('Stand nicht verfügbar') : !run || (running && !run.total) ? '…'
    : running ? t('{read} von {total} Formularen gelesen …', { read: run.read, total: Math.max(run.read, run.total) })
      : run.state === 'failed' ? t('Abgebrochen, weil EHRbase nicht geantwortet hat. {known}.', { known: known! })
        : run.state === 'done' ? t('Neu aufgebaut. {known}.', { known: known! }) + unreadable : known;
  return <div className="cfg-probe">
    <div><strong>{t('Verzeichnis ausgefüllter Formulare')}</strong>
      <span role="status" data-state={failed || run?.state === 'failed' ? 'error' : running ? 'pending' : unreadable ? 'warning' : run?.state === 'done' ? 'ok' : undefined}>{status}</span></div>
    <button type="button" className="btn btn-secondary" disabled={running} onClick={() => void load('/rebuild', { method: 'POST' })}>{t('Neu aufbauen')}</button>
  </div>;
}

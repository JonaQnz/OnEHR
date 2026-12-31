import { t } from 'core';
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useBlocker } from 'react-router-dom';

type Draft = { save?: () => Promise<void>; busy: boolean };
type Registry = {
  drafts: Set<Draft>;
  leave: (action: () => void) => void;
};

const DraftContext = createContext<Registry | null>(null);

// The patient cockpit and a workflow may both remain mounted. React Router
// supports a single blocker, so collect every dirty editor at the route root.
export function DraftNavigation({ children }: { children: ReactNode }) {
  const [drafts] = useState(() => new Set<Draft>());
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const blocker = useBlocker(useCallback(() => drafts.size > 0, [drafts]));
  const blocked = blocker.state === 'blocked';
  const canSave = [...drafts].every(draft => draft.save);
  const open = blocked || Boolean(pending);
  useLayoutEffect(() => {
    if (open) dialog.current?.showModal?.();
    else setError('');
  }, [open]);
  function cancel() {
    if (blocked) blocker.reset();
    setPending(null);
  }
  function proceed() {
    if (blocked) blocker.proceed();
    else pending?.();
    setPending(null);
  }
  async function leave(save: boolean) {
    if (saving) return;
    if ([...drafts].some(draft => draft.busy)) {
      setError(t('Ein Speichervorgang läuft. Bitte warten Sie, bis er abgeschlossen ist.'));
      return;
    }
    if (save) {
      setSaving(true);
      try {
        for (const draft of [...drafts]) await draft.save?.();
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : t('Speichern fehlgeschlagen.'));
        return;
      } finally { setSaving(false); }
    }
    proceed();
  }
  return <DraftContext.Provider value={{ drafts, leave: action => {
    if (drafts.size) setPending(() => action);
    else action();
  } }}>
    {children}
    {open && <dialog ref={dialog} aria-label={t('Ungespeicherte Änderungen')} className="draft-navigation"
      onCancel={event => { event.preventDefault(); if (!saving) cancel(); }}>
      <h3>{t('Ungespeicherte Änderungen')}</h3>
      <p>{canSave ? t('Möchten Sie die offenen Entwürfe vor dem Verlassen speichern?') : t('Beim Wechsel gehen Ihre ungespeicherten Änderungen verloren.')}</p>
      {error && <p role="alert">{error}</p>}
      {canSave && <button className="btn btn-primary" disabled={saving} onClick={() => void leave(true)}>{t('Entwürfe speichern und verlassen')}</button>}
      <button className="btn btn-secondary" disabled={saving} onClick={cancel}>{t('Weiter bearbeiten')}</button>
      <button className="btn" disabled={saving} onClick={() => void leave(false)}>{t('Änderungen verwerfen und verlassen')}</button>
    </dialog>}
  </DraftContext.Provider>;
}

export function useGuardedExit() {
  return useContext(DraftContext)?.leave;
}

export function useDraftGuard(active: boolean, busy: boolean, save: Draft['save']) {
  const drafts = useContext(DraftContext)?.drafts;
  useLayoutEffect(() => {
    if (!active && !busy) return;
    const draft = { save, busy };
    drafts?.add(draft);
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      drafts?.delete(draft);
      window.removeEventListener('beforeunload', warn);
    };
  }, [active, busy, save, drafts]);
  return Boolean(drafts);
}

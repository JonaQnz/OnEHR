import { t } from 'core';
import { useCallback, useEffect } from 'react';
import type { FormSaveStatus } from './formSaveCoordinator';

const DEFAULT_UNSAVED_MESSAGE = t('Es gibt ungespeicherte Änderungen. Seite trotzdem verlassen?');

export function isSaveDirty(status: FormSaveStatus): boolean {
  return status === 'saving'
    || status === 'pending'
    || status === 'exclusive'
    || status === 'error'
    || status === 'conflict';
}

export function useUnsavedChangesGuard(
  dirty: boolean,
  message = DEFAULT_UNSAVED_MESSAGE,
): { confirmLeave: () => boolean } {
  useEffect(() => {
    if (!dirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = message;
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [dirty, message]);

  const confirmLeave = useCallback(() => {
    if (!dirty) return true;
    return window.confirm(message);
  }, [dirty, message]);

  return { confirmLeave };
}

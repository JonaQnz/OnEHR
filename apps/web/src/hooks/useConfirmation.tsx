import { t } from 'core';
import { useLayoutEffect, useRef, useState } from 'react';

export function useConfirmation() {
  const ref = useRef<HTMLDialogElement>(null);
  const [prompt, setPrompt] = useState<{ message: string; label: string; resolve: (value: boolean) => void }>();
  useLayoutEffect(() => { if (prompt) ref.current?.showModal?.(); }, [prompt]);
  function finish(value: boolean) {
    setPrompt(undefined);
    prompt?.resolve(value);
  }
  function ask(message: string, label: string) {
    return new Promise<boolean>(resolve => setPrompt({ message, label, resolve }));
  }
  const dialog = prompt && <dialog ref={ref} className="studio-confirm" aria-labelledby="confirm-title"
    onCancel={event => { event.preventDefault(); finish(false); }}>
    <h2 id="confirm-title">{prompt.label}</h2>
    <p>{prompt.message}</p>
    <button className="btn btn-secondary" onClick={() => finish(false)}>{t('Abbrechen')}</button>
    <button className="btn" onClick={() => finish(true)}>{prompt.label}</button>
  </dialog>;
  return { ask, dialog };
}

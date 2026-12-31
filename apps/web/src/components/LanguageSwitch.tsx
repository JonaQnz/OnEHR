import { currentLanguage, t } from 'core';
import { useState } from 'react';
import { Languages } from 'lucide-react';
import { useGuardedExit } from '../hooks/useDraftGuard';
import { chooseLanguage, offeredLanguages } from '../integration/language';

/** Each language is named in itself, so everybody finds their own. */
export default function LanguageSwitch({ className }: { className?: string }) {
  const guardedExit = useGuardedExit();
  const [failed, setFailed] = useState(false);
  const languages = offeredLanguages();
  if (languages.length < 2) return null;
  const choose = (language: string) => {
    const change = () => { setFailed(false); chooseLanguage(language).catch(() => setFailed(true)); };
    if (guardedExit) guardedExit(change); else change();
  };
  return <label className={className ?? 'language-switch'}>
    <Languages size={17} aria-hidden="true" />
    <select aria-label={currentLanguage() === 'en' ? t('Sprache') : `${t('Sprache')} / Language`} value={currentLanguage()} onChange={(event) => choose(event.target.value)}>
      {languages.map(({ code, name }) => <option key={code} value={code} lang={code}>{name}</option>)}
    </select>
    {failed && <span role="alert">{t('Die Sprache ließ sich nicht ändern.')}</span>}
  </label>;
}

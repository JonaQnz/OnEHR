import { currentLocale, t } from 'core';
import type { DocumentCandidate } from 'core';

/** Lets the user name the document a section should open. */
export function DocumentChoice({ candidates, onPick }: { candidates: readonly DocumentCandidate[]; onPick: (reference: string) => void }) {
  return (
    <div style={{ padding: '1rem 1.1rem' }}>
      <p style={{ margin: '0 0 .6rem', fontWeight: 600 }}>{t('Es gibt mehrere Dokumente. Welches soll geöffnet werden?')}</p>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: '.4rem' }}>
        {candidates.map((item) => {
          const time = item.time && !Number.isNaN(Date.parse(item.time)) ? new Date(item.time).toLocaleString(currentLocale(), { dateStyle: 'medium', timeStyle: 'short' }) : undefined;
          const origin = [time, item.author].filter(Boolean).join(' · ');
          return (
            <li key={item.reference}>
              <button type="button" className="btn btn-secondary" onClick={() => onPick(item.reference)}
                style={{ width: '100%', display: 'block', textAlign: 'left', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                <span style={{ display: 'block' }}>{item.summary || t('Ohne lesbaren Inhalt')}</span>
                {origin && <small style={{ color: 'var(--text-muted)', fontWeight: 400 }}>{origin}</small>}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

import { sectionBehavior, type CompositionFormBlock } from 'core';

type Change = Partial<CompositionFormBlock>;
const hint = { fontSize: '.76rem', color: '#64748b', lineHeight: 1.4, margin: '.2rem 0 .6rem' };

const EXPLANATION: Record<string, string> = {
  '': 'Der Formularteil folgt dem Modus, in dem das ganze Formular geöffnet wird.',
  create: 'Beim Finalisieren entsteht immer ein neues Dokument, auch wenn Startwerte übernommen wurden.',
  edit: 'Öffnet ein vorhandenes Dokument. Gespeichert wird nur, wenn etwas geändert wurde.',
  view: 'Zeigt bei jedem Öffnen den aktuellen Stand. Hier kann nichts eingegeben und nichts gespeichert werden.',
};

/** What a section is for, in the words of its settings. */
export const SECTION_MODES = { create: 'Neu erfassen', prefill: 'Neu erfassen', edit: 'Bestehendes bearbeiten', view: 'Nur anzeigen' } as const;

/** What a section does with its data. Offers valid combinations only, see `normalizeCompositionDefinition`. */
export function SectionBehaviorFields({ block, onChange }: { block: CompositionFormBlock; onChange: (change: Change) => void }) {
  const mode = block.mode === 'prefill' ? 'create' : block.mode;
  const usesData = mode ? sectionBehavior({ ...block, mode }, 'create').load === 'provider' || block.mode === 'prefill' : block.load === 'provider';
  const setMode = (next: string) => onChange({
    mode: (next || undefined) as CompositionFormBlock['mode'], load: undefined, onMultiple: undefined, whenMissing: undefined,
    ...(next === 'edit' || next === 'view' ? { manualAdd: undefined, requireAtLeastOne: undefined } : {}),
    ...(next === 'view' ? { optional: undefined, saveDefaults: undefined } : {}),
  });
  // "Neu erfassen" may still have been stored as mode 'prefill'.
  const setLoad = (load: string) => onChange({ ...(mode ? { mode } : {}), load: load as 'never' | 'provider', ...(load === 'never' ? { onMultiple: undefined } : {}) });

  return (
    <div>
      <label className="form-label">Was ermöglicht dieser Formularteil?
        <select className="form-input" value={mode || ''} onChange={(event) => setMode(event.target.value)}>
          <option value="">Wie das ganze Formular</option>
          {(['create', 'edit', 'view'] as const).map((key) => <option key={key} value={key}>{SECTION_MODES[key]}</option>)}
        </select>
      </label>
      <p style={hint}>{EXPLANATION[mode || '']}</p>
      {(!mode || mode === 'create') && (
        <label className="form-label">{mode ? 'Startwerte' : 'Daten vorausfüllen'}
          <select className="form-input" value={usesData ? 'provider' : 'never'} onChange={(event) => setLoad(event.target.value)}>
            <option value="never">{mode ? 'Leer beginnen' : 'Nicht vorausfüllen'}</option>
            <option value="provider">{mode ? 'Aus vorhandenem Dokument übernehmen' : 'Aus EHR/KIS laden'}</option>
          </select>
        </label>
      )}
      {mode === 'edit' && (
        <label className="form-label">Wenn es noch kein Dokument gibt
          <select className="form-input" value={block.whenMissing || 'create'} onChange={(event) => onChange({ whenMissing: event.target.value === 'none' ? 'none' : undefined })}>
            <option value="create">Neues Dokument beginnen</option>
            <option value="none">Leer lassen, keine Eingabe</option>
          </select>
        </label>
      )}
      {usesData && (
        <label className="form-label">Bei mehreren passenden Dokumenten
          <select className="form-input" value={block.onMultiple || (mode === 'edit' ? 'ask' : 'latest')} onChange={(event) => onChange({ onMultiple: event.target.value as 'latest' | 'ask' })}>
            <option value="latest">Das neueste verwenden</option>
            <option value="ask">Beim Öffnen auswählen lassen</option>
          </select>
        </label>
      )}
    </div>
  );
}

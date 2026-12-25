import { useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import '../panels.css';

/** What is being edited, with the actions that concern it as a whole. */
export function PanelHeader({ icon, kind, title, tone = 'neutral', children }: { icon: ReactNode; kind: string; title: string; tone?: 'neutral' | 'form' | 'widget'; children?: ReactNode }) {
  return (
    <header className={`dp-header is-${tone}`}>
      <span className="dp-item-icon" aria-hidden>{icon}</span>
      <div><small>{kind}</small><h2>{title}</h2></div>
      {children && <div className="dp-header-actions">{children}</div>}
    </header>
  );
}

export function PanelSection({ title, badge, closed = false, children }: { title: string; badge?: ReactNode; closed?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(!closed);
  const id = useId();
  return (
    <section className="dp-section">
      <button type="button" className="dp-section-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen((current) => !current)}>
        <span>{title}</span>{badge && <small>{badge}</small>}<ChevronRight size={15} className="dp-chevron" aria-hidden />
      </button>
      {open && <div id={id} className="dp-section-body">{children}</div>}
    </section>
  );
}

export function SwitchRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const id = useId();
  return (
    <div className="dp-switch">
      <label><span>{label}</span><input type="checkbox" role="switch" checked={checked} aria-describedby={hint ? id : undefined} onChange={(event) => onChange(event.target.checked)} /></label>
      {hint && <p id={id} className="dp-hint">{hint}</p>}
    </div>
  );
}

export function Segmented<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; onChange: (value: T) => void }) {
  const id = useId();
  return (
    <div className="dp-field">
      <span id={id}>{label}</span>
      <div className="dp-segmented" role="group" aria-labelledby={id}>
        {options.map((option) => <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>{option.label}</button>)}
      </div>
    </div>
  );
}

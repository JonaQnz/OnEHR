import { currentLocale, t } from 'core';
import { useContext, type ReactNode } from 'react';
import { Link, type LinkProps } from 'react-router-dom';
import { ChevronRight, CircleCheck, CircleDashed, CircleHelp, CircleX, FlaskConical, Server, type LucideIcon } from 'lucide-react';
import type { MappingCounts, MappingOutcome, MappingSystem } from 'core';
import { DesignedForm } from './designedForm';

const OUTCOMES: Array<[MappingOutcome, string, LucideIcon]> = [
  ['arrives', t('kommt an'), CircleCheck], ['unclear', t('unklar'), CircleHelp], ['lost', t('geht verloren'), CircleX], ['untested', t('nicht geprüft'), CircleDashed],
];

/** How a template's fields split up. The numbers stand next to it as text. */
export function OutcomeMeter({ counts }: { counts: MappingCounts }) {
  const total = OUTCOMES.reduce((sum, [key]) => sum + counts[key], 0) || 1;
  return <span className="mapping-meter" role="img" aria-label={OUTCOMES.filter(([key]) => counts[key]).map(([key, title]) => `${counts[key]} ${title}`).join(', ')}>
    {OUTCOMES.map(([key]) => counts[key] > 0 && <span key={key} className={`is-${key}`} style={{ flexGrow: counts[key] / total }} />)}
  </span>;
}

/** `silent` where the text beside it says the same. */
export function OutcomeIcon({ outcome, size = 15, silent = false }: { outcome: MappingOutcome; size?: number; silent?: boolean }) {
  const [, title, Icon] = OUTCOMES.find(([key]) => key === outcome)!;
  return <Icon size={size} className={`mapping-icon is-${outcome}`} {...(silent ? { 'aria-hidden': true } : { 'aria-label': title, role: 'img' })} />;
}

/** Leads to another page. From the designer in a new tab, because the form there may not be saved yet. */
export function PageLink(props: LinkProps) {
  return <Link {...props} {...(useContext(DesignedForm) ? { target: '_blank', rel: 'noreferrer' } : {})} />;
}

/** A part of the details that stays closed until someone wants it. */
export function Fold({ title, children }: { title: ReactNode; children: ReactNode }) {
  return <details className="side-section side-more"><summary><ChevronRight size={14} />{title}</summary>{children}</details>;
}

const time = (iso: string): string => {
  const date = new Date(iso);
  const day = date.toDateString() === new Date().toDateString() ? t('heute') : date.toLocaleDateString(currentLocale(), { day: '2-digit', month: '2-digit' });
  return `${day}, ${date.toLocaleTimeString(currentLocale(), { hour: '2-digit', minute: '2-digit' })}`;
};

/** Which system the page shows, and how current its list of mappings is. */
export function SystemBadge({ system }: { system: MappingSystem }) {
  const Icon = system.purpose === 'test' ? FlaskConical : Server;
  return <span className="mapping-system" title={system.loadedAt ? t('Liste der Mappings vom {time} Uhr', { time: time(system.loadedAt) }) : undefined}>
    <Icon size={15} />
    <span><strong>{system.name}</strong><small>{system.purpose === 'test' ? t('Testsystem') : system.purpose === 'production' ? t('Echtbetrieb') : t('Verbindung')}{system.loadedAt && t(' · Stand {time}', { time: time(system.loadedAt) })}</small></span>
  </span>;
}

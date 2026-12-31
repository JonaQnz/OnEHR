import { t } from 'core';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import type { FormBundle } from '../integration/formBundle';
import '../pages/studio.css';

type State = 'ready' | 'missing' | 'unchecked';
interface Requirement {
  key: string;
  name: string;
  text: string;
  optional: boolean;
  /** Where a missing one is supplied. */
  link?: { to: string; label: string };
  check?: () => Promise<{ state: State; version?: string }>;
}

const STATE: Record<State, [string, string]> = { ready: ['is-live', t('Vorhanden')], missing: ['is-draft', t('Fehlt')], unchecked: ['is-muted', t('Nicht geprüft')] };
const PROVIDER_NAMES: Record<string, string> = { 'hapi-terminology': t('HAPI-Terminologie-Plugin') };

async function read(path: string) {
  const response = await fetch(`${API_BASE_URL}/terminology/${path}`);
  if (!response.ok) throw new Error();
  return response.json();
}

/** What a package needs besides its own content, in the order it has to be set up. */
export function requirementsOf({ manifest, content }: FormBundle): Requirement[] {
  const needs = (type: string) => manifest.items.some((item) => item.type === type);
  const result: Requirement[] = [];
  if (needs('template') || needs('stored-query')) {
    result.push({ key: 'ehrbase', name: 'EHRbase', optional: false, text: t('Speichert die Dokumente. Template und Abfragen werden beim Import dort angelegt.') });
  }
  const references = content?.terminologyReferences || [];
  const own = content?.terminologies || [];
  for (const id of new Set([...own, ...references].map((entry) => entry.providerId))) {
    const optional = !own.some((entry) => entry.providerId === id) && references.every((entry) => entry.providerId !== id || entry.optional === true);
    result.push({
      key: `provider:${id}`, name: PROVIDER_NAMES[id] || t('Terminologie-Anbieter „{id}“', { id }), optional,
      text: optional ? t('Mit Terminologieserver. Nur für Codesuche und Codeprüfung nötig.') : t('Mit Terminologieserver. Verwaltet die Codelisten des Pakets.'),
      link: { to: '/plugins', label: t('Plugin aktivieren') },
      check: async () => ({ state: (await read('providers')).some((entry: { id: string }) => entry.id === id) ? 'ready' : 'missing' }),
    });
  }
  for (const reference of references) {
    const { providerId: provider, bindingId, bindingVersion, namespace, namespaceVersion } = reference;
    const query = (values: Record<string, string | undefined>) => new URLSearchParams(Object.entries(values).filter((entry): entry is [string, string] => Boolean(entry[1])));
    result.push({
      key: reference.key, name: [reference.label, bindingVersion || namespaceVersion].filter(Boolean).join(' '), optional: reference.optional === true,
      text: reference.optional === true ? t('Terminologie, nicht im Paket enthalten. Ohne sie werden Codes von Hand eingegeben.') : t('Terminologie, nicht im Paket enthalten. Ohne sie lassen sich Einträge mit Code nicht speichern.'),
      link: { to: '/terminology', label: t('Nach dem Import hochladen') },
      check: async () => {
        if (bindingId) {
          const binding = await read(`bindings/${encodeURIComponent(bindingId)}?${query({ provider, bindingVersion })}`);
          return { state: binding ? 'ready' : 'missing', version: binding?.bindingVersion };
        }
        const { status } = await read(`validate?${query({ provider, namespace, namespaceVersion, code: '-' })}`);
        return { state: status === 'valid' || status === 'invalid-code' ? 'ready' : String(status).startsWith('unknown-') ? 'missing' : 'unchecked' };
      },
    });
  }
  for (const item of manifest.items.filter((entry) => entry.type === 'script-connector')) {
    result.push({ key: item.key, name: item.name, optional: false, text: t('Script-Connector. Muss hier unter demselben Namen eingerichtet sein.'), link: { to: '/config', label: t('Zu den Einstellungen') } });
  }
  return result;
}

export function PackageRequirements({ bundle }: { bundle: FormBundle }) {
  const [states, setStates] = useState<Record<string, { state: State; version?: string }>>({});
  const requirements = requirementsOf(bundle);
  useEffect(() => {
    let active = true;
    setStates({});
    for (const { key, check } of requirementsOf(bundle)) {
      void check?.().catch(() => ({ state: 'unchecked' as const })).then((state) => { if (active) setStates((current) => ({ ...current, [key]: state })); });
    }
    return () => { active = false; };
  }, [bundle]);

  if (!requirements.length) return <p>{t('Keine. Das Paket enthält alles, was es braucht.')}</p>;
  return (
    <div className="bundle-rows">
      {requirements.map(({ key, name, text, optional, link, check }) => {
        const result = states[key];
        return (
          <div key={key} className="bundle-row" style={{ flexWrap: 'wrap' }}>
            <div className="bundle-row-main" style={{ flexBasis: '16rem' }}>
              <div className="bundle-row-name">{name} {result?.version && <span className="bundle-version">{result.version}</span>}</div>
              <div className="bundle-row-message">{text}{result?.state === 'missing' && link && <> <Link to={link.to}>{link.label}</Link></>}</div>
            </div>
            <span className={`studio-status ${optional ? 'is-muted' : 'is-info'}`}>{optional ? 'optional' : t('erforderlich')}</span>
            {check && result && <span className={`studio-status ${STATE[result.state][0]}`}>{STATE[result.state][1]}</span>}
          </div>
        );
      })}
    </div>
  );
}

/**
 * External terminologies (ICD-10-GM, OPS, ...) the forms of this instance
 * refer to. A form package brings only the reference; the content is
 * uploaded here, at any time after the import.
 */
import { t } from 'core';
import type { TerminologyImport } from 'core';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import { terminologyOptions, terminologyRefKey } from './formBundleService';
import { terminologyProviderRegistry } from './terminologyProviderRegistry';

export interface TerminologyReference {
  key: string;
  providerId: string;
  label: string;
  namespace?: string;
  bindingId?: string;
  /** Set when the forms insist on one version. */
  requiredVersion?: string;
  /** 'unknown' - the terminology server cannot be asked right now. */
  state: 'available' | 'missing' | 'unknown';
  /** The version fields use now. */
  version?: string;
  canImport: boolean;
  usedBy: string[];
}

export async function listTerminologyReferences(): Promise<TerminologyReference[]> {
  const forms = await prisma.form.findMany({ where: { status: { in: ['draft', 'published'] } }, select: { name: true, canonical_json: true }, orderBy: { name: 'asc' } });
  const found = new Map<string, { option: any; usedBy: Set<string> }>();
  for (const form of forms) {
    for (const option of terminologyOptions(form.canonical_json as Record<string, any>)) {
      if (!option.bindingId && !option.namespace) continue;
      const key = terminologyRefKey(option);
      const entry = found.get(key) || { option, usedBy: new Set<string>() };
      entry.usedBy.add(form.name);
      found.set(key, entry);
    }
  }
  const own = new Map<string, Promise<Array<{ bindingId: string; namespace?: string }>>>();
  const result = await Promise.all([...found].map(async ([key, { option, usedBy }]): Promise<TerminologyReference | undefined> => {
    const provider = terminologyProviderRegistry.get(option.providerId);
    const requiredVersion: string | undefined = option.bindingVersion || option.namespaceVersion || undefined;
    const reference = {
      key, providerId: option.providerId, label: option.label || option.id || option.bindingId || option.namespace,
      ...(option.namespace ? { namespace: option.namespace } : {}), ...(option.bindingId ? { bindingId: option.bindingId } : {}), ...(requiredVersion ? { requiredVersion } : {}),
      canImport: Boolean(provider?.import && option.namespace), usedBy: [...usedBy],
    };
    try {
      if (provider?.manage) {
        if (!own.has(provider.id)) own.set(provider.id, provider.manage.listTerminologies());
        // Self-authored lists are edited on the same page already.
        if ((await own.get(provider.id)!).some((entry) => (option.bindingId ? entry.bindingId === option.bindingId : entry.namespace === option.namespace))) return undefined;
      }
      if (!provider) return { ...reference, state: 'unknown' };
      if (!option.bindingId) {
        // There is no list of code systems to ask. Whether any code can be checked says the same.
        const { status } = await provider.validate({ namespace: option.namespace, namespaceVersion: option.namespaceVersion, code: '-' });
        const state = status === 'valid' || status === 'invalid-code' ? 'available' : status.startsWith('unknown-') ? 'missing' : 'unknown';
        return { ...reference, state };
      }
      if (!provider.discover) return { ...reference, state: 'unknown' };
      const binding = await provider.discover.getBinding(option.bindingId, option.bindingVersion);
      return { ...reference, state: binding ? 'available' : 'missing', ...(binding?.bindingVersion ? { version: binding.bindingVersion } : {}) };
    } catch { return { ...reference, state: 'unknown' }; }
  }));
  return result.filter((entry): entry is TerminologyReference => Boolean(entry)).sort((a, b) => a.label.localeCompare(b.label, 'de'));
}

const MAX_CODES = 200_000;

/** Checks an upload before anything is sent to the terminology server. */
export function terminologyImportFrom(body: unknown): TerminologyImport {
  const input = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const text = (key: string, required = true): string | undefined => {
    const value = typeof input[key] === 'string' ? (input[key] as string).trim() : '';
    if (required && !value) throw new HttpError(400, t('"{key}" fehlt.', { key }));
    return value || undefined;
  };
  const version = text('version')!;
  if (!/^[\w.-]{1,40}$/.test(version)) throw new HttpError(400, t('Die Version darf nur Buchstaben, Ziffern, Punkt und Bindestrich enthalten, z. B. 2026.'));
  const concepts = Array.isArray(input.concepts) ? input.concepts : [];
  if (!concepts.length) throw new HttpError(400, t('Die Datei enthält keine Codes.'));
  if (concepts.length > MAX_CODES) throw new HttpError(413, t('Mehr als {MAX_CODES} Codes lassen sich hier nicht hochladen. Bitte direkt auf dem Terminologieserver einspielen.', { MAX_CODES }));
  const codes = new Set<string>();
  const checked = concepts.map((concept: any) => {
    const code = typeof concept?.code === 'string' ? concept.code.trim() : '';
    if (!code || codes.has(code)) throw new HttpError(400, code ? t('Der Code {code} kommt mehrfach vor.', { code }) : t('Ein Eintrag hat keinen Code.'));
    codes.add(code);
    return { code, ...(typeof concept.display === 'string' && concept.display.trim() ? { display: concept.display.trim() } : {}), ...(concept.active === false ? { active: false } : {}) };
  });
  const bindingId = text('bindingId', false);
  const copyright = text('copyright', false);
  return { namespace: text('namespace')!, ...(bindingId ? { bindingId } : {}), label: text('label')!, version, ...(copyright ? { copyright } : {}), concepts: checked };
}

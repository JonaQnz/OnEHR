import { t } from 'core';
import { isAxiosError } from 'axios';
import type { ConnectionMapping } from 'plugin-api';
import { errorOrigin } from '../middleware/diagnostics';
import { getActiveEhrbaseConnection, type EhrbaseConnection } from './configService';
import { findConnectionAuthProvider } from './ehrbaseConnectionPlugins';

export interface MappingCatalog {
  mappings: readonly ConnectionMapping[];
  /** When the list was read; after a failed attempt this is the time of the last good one. */
  loadedAt?: string;
  /** Why there is no (current) list. */
  unavailable?: { code: 'not-supported' | 'not-configured' | 'rejected' | 'unreachable'; message: string };
}

/** A mapping changes with a release of the other system, so ten minutes old is still current. */
const FRESH_MS = 10 * 60_000;
const kept = new Map<string, { mappings: ConnectionMapping[]; loadedAt: number }>();
const loading = new Map<string, Promise<ConnectionMapping[]>>();

function explain(error: unknown, connection: EhrbaseConnection): NonNullable<MappingCatalog['unavailable']> {
  if ((error as { code?: unknown } | undefined)?.code === 'NOT_CONFIGURED') {
    return { code: 'not-configured', message: t('Für „{name}“ ist noch keine Mapping-Service-URL hinterlegt. Sie steht unter Einstellungen, Verbindungen.', { name: connection.name }) };
  }
  const status = isAxiosError(error) ? error.response?.status : undefined;
  if (status === 401 || status === 403) return { code: 'rejected', message: t('Der Mapping-Dienst hat die Anmeldung abgelehnt (HTTP {status}). Dienstkonto und Client-ID der Verbindung prüfen.', { status }) };
  return { code: 'unreachable', message: status ? t('Der Mapping-Dienst hat nicht wie erwartet geantwortet (HTTP {status}).', { status }) : t('Der Mapping-Dienst ist gerade nicht erreichbar.') };
}

/** The list of conversions of the active connection. It never throws: a missing list is something the pages can show. */
export async function loadMappingCatalog({ refresh = false, connection = getActiveEhrbaseConnection() }: { refresh?: boolean; connection?: EhrbaseConnection } = {}): Promise<MappingCatalog> {
  const provider = findConnectionAuthProvider(connection.authPlugin);
  if (!provider?.listMappings) {
    return { mappings: [], unavailable: { code: 'not-supported', message: t('„{name}“ stellt keine Mapping-Liste bereit. Das können nur Verbindungen, deren Anmeldeart eine Mapping-Liste mitbringt.', { name: connection.name }) } };
  }
  const key = JSON.stringify([connection.id, connection.url, (connection as unknown as Record<string, unknown>).mappingBaseUrl]);
  const known = kept.get(key);
  if (known && !refresh && Date.now() - known.loadedAt < FRESH_MS) return { mappings: known.mappings, loadedAt: new Date(known.loadedAt).toISOString() };
  try {
    const request = loading.get(key) ?? provider.listMappings(connection as unknown as Parameters<NonNullable<typeof provider.listMappings>>[0]);
    loading.set(key, request);
    const mappings = await request;
    const loadedAt = Date.now();
    kept.set(key, { mappings, loadedAt });
    return { mappings, loadedAt: new Date(loadedAt).toISOString() };
  } catch (error) {
    const unavailable = explain(error, connection);
    if (unavailable.code === 'unreachable') console.warn('[mappingCatalogService] Could not read the list of mappings', JSON.stringify(errorOrigin(error)));
    return { mappings: known?.mappings ?? [], ...(known ? { loadedAt: new Date(known.loadedAt).toISOString() } : {}), unavailable };
  } finally {
    loading.delete(key);
  }
}

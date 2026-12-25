import axios from 'axios';
import type { ConnectionAuthConnection, ConnectionMapping } from 'plugin-api';

/** An entry of `GET /api/v1/mappings`. The service has neither a request for a single mapping nor one that changes something. */
interface HipMapping {
  mappingId?: unknown; mappingName?: unknown; mappingVersion?: unknown; status?: unknown; templateId?: unknown;
  sourceProtocol?: unknown; sourceProtocolType?: unknown; targetProtocol?: unknown; targetProtocolType?: unknown;
  matchingConditions?: { condition?: unknown; expectedValue?: unknown; anyExpectedValue?: unknown }[];
}

/** Pages hold 20 entries. The limit only keeps a faulty answer from running forever. */
const MOST_PAGES = 100;

const text = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

export function mappingServiceAddress(connection: ConnectionAuthConnection): string {
  const address = text(connection.mappingBaseUrl).replace(/\/+$/, '');
  if (!address) throw Object.assign(new Error(`Mapping service URL for connection '${connection.name}' is not configured`), { code: 'NOT_CONFIGURED' });
  return address;
}

function toMapping(entry: HipMapping): ConnectionMapping[] {
  const id = text(entry?.mappingId);
  if (!id) return [];
  // "HL7 FHIR Condition (R4) -> openEHR vg_Diagnosis.v1.2.0 (main|8c06ece)": the end names the build it came with.
  const [, name = '', build] = /^(.*?)(?:\s*\(([^()]*\|[^()]*)\))?$/s.exec(text(entry.mappingName)) ?? [];
  const version = [text(entry.mappingVersion), build?.replace('|', ' ')].filter(Boolean).join(' · ');
  const templateId = text(entry.templateId);
  return [{
    id,
    name: name || id,
    ...(version ? { version } : {}),
    active: text(entry.status).toUpperCase() === 'ACTIVATED',
    source: { protocol: text(entry.sourceProtocol), type: text(entry.sourceProtocolType) },
    target: { protocol: text(entry.targetProtocol), type: text(entry.targetProtocolType) },
    ...(templateId ? { templateId } : {}),
    conditions: (Array.isArray(entry.matchingConditions) ? entry.matchingConditions : []).flatMap(({ condition, expectedValue, anyExpectedValue }) => (text(condition)
      ? [{ path: text(condition), values: (Array.isArray(anyExpectedValue) ? anyExpectedValue : [expectedValue]).map(text).filter(Boolean) }] : [])),
  }];
}

export async function fetchHipMappings(address: string, headers: Record<string, string>): Promise<ConnectionMapping[]> {
  const mappings = new Map<string, ConnectionMapping>();
  for (let page = 0; page < MOST_PAGES; page++) {
    const { data } = await axios.get(`${address}/api/v1/mappings`, { headers: { ...headers, Accept: 'application/json' }, params: { page }, timeout: 10_000, maxRedirects: 0 });
    if (!Array.isArray(data?.entries)) throw new Error('The mapping service answered in an unknown format');
    for (const mapping of (data.entries as HipMapping[]).flatMap(toMapping)) mappings.set(mapping.id, mapping);
    if (!data.entries.length || !data.links?.next) break;
  }
  return [...mappings.values()];
}

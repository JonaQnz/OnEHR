import { msg, t } from 'plugin-api';
import type { FormBuilderPlugin, JsonObject } from 'plugin-api';

/**
 * Backed by OpenPLZ API (https://www.openplzapi.org,
 * https://github.com/openpotato/openplzapi) - an open-source project built
 * on public administrative-boundary data (OpenStreetMap/official registers),
 * not a proprietary postal-code vendor. It is also self-hostable: whoever
 * must not ask a service on the internet runs their own and enters its
 * address in the settings.
 */
const PUBLIC_SERVICE = 'https://openplzapi.org';
const COUNTRIES: Record<string, { name: string; digits: number }> = {
  DE: { name: msg('Deutschland'), digits: 5 }, AT: { name: msg('Österreich'), digits: 4 }, CH: { name: msg('Schweiz'), digits: 4 }, LI: { name: 'Liechtenstein', digits: 4 },
};
const KEEP_MS = 24 * 60 * 60 * 1000;
const KEEP_MAX = 500;

interface OpenPlzLocality {
  name?: string;
  federalState?: { name?: string };
  canton?: { name?: string };
  municipality?: { name?: string };
}
export interface PostalResult { ort: string; bundesland: string; land: string; orte: string[] }

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Looks postal codes up and remembers the answers for a day; they hardly ever change. */
export class PostalLookup {
  private readonly known = new Map<string, { at: number; result: PostalResult }>();
  constructor(private readonly getBaseUrl: () => string, private readonly request: typeof fetch = (...args) => fetch(...args), private readonly now = () => Date.now()) {}

  /** Throws an Error with a sentence for the user. */
  async find(plzInput: unknown, countryInput: unknown): Promise<PostalResult> {
    const plz = typeof plzInput === 'number' ? String(plzInput) : text(plzInput);
    if (!plz) throw new Error(t('Postleitzahl fehlt.'));
    const code = text(countryInput)?.toUpperCase() || 'DE';
    const country = Object.hasOwn(COUNTRIES, code) ? COUNTRIES[code] : undefined;
    if (!country) throw new Error(t('Land "{code}" wird nicht unterstützt (DE/AT/CH/LI).', { code }));
    if (!new RegExp(`^\\d{${country.digits}}$`).test(plz)) throw new Error(t('Eine Postleitzahl für {name} hat {digits} Ziffern.', { name: country.name, digits: country.digits }));

    const url = `${this.getBaseUrl()}/${code.toLowerCase()}/Localities?postalCode=${plz}&page=1&pageSize=50`;
    const cached = this.known.get(url);
    if (cached && this.now() - cached.at < KEEP_MS) return cached.result;

    let response: Response;
    try {
      response = await this.request(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
    } catch (error) {
      throw new Error(error instanceof Error && /timeout|abort/i.test(`${error.name} ${error.message}`)
        ? t('Der PLZ-Dienst hat nicht innerhalb von 5 Sekunden geantwortet.') : t('Der PLZ-Dienst ist nicht erreichbar.'));
    }
    if (!response.ok) throw new Error(t('Der PLZ-Dienst antwortete mit HTTP {status}.', { status: response.status }));
    const localities = await response.json().catch(() => undefined) as OpenPlzLocality[] | undefined;
    if (!Array.isArray(localities)) throw new Error(t('Der PLZ-Dienst lieferte keine gültige Antwort.'));
    const orte = [...new Set(localities.flatMap((entry) => text(entry?.name) || text(entry?.municipality?.name) || []))];
    if (!orte.length) throw new Error(t('Keine Ortschaft zu Postleitzahl "{plz}" gefunden.', { plz }));
    const states = [...new Set(localities.flatMap((entry) => text(entry?.federalState?.name) || text(entry?.canton?.name) || []))];
    const result = { ort: orte[0], bundesland: states[0] || '', land: country.name, orte };
    if (this.known.size >= KEEP_MAX) this.known.delete(this.known.keys().next().value!);
    this.known.set(url, { at: this.now(), result });
    return result;
  }
}

const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'org.openehr.postal-lookup',
    version: '1.1.0',
    apiVersion: '1.0',
    name: msg('Postleitzahl-Nachschlage'),
    description: msg('Ermittelt Ort und Bundesland zu einer Postleitzahl (DE/AT/CH/LI) über die quelloffene OpenPLZ API, zum Aufruf aus einem Form Script.'),
    extensionPoints: ['scripting', 'settings', 'ui'],
    permissions: ['network:request'],
  },
  activate(context) {
    const lookup = new PostalLookup(() => (text(context.getSettings().baseUrl) || PUBLIC_SERVICE).replace(/\/+$/, ''));
    context.registerSettingsPanel({
      key: 'postal-lookup-settings',
      panelId: 'formbuilder.postal-lookup.settings',
      label: msg('Postleitzahlen'),
      scope: 'global',
      propertySchema: {
        type: 'object',
        properties: {
          baseUrl: { type: 'string', format: 'uri', title: msg('Adresse des PLZ-Dienstes'), description: msg('Leer: der öffentliche Dienst https://openplzapi.org. OpenPLZ lässt sich auch selbst betreiben; dann hier die eigene Adresse eintragen.') },
        },
      },
    });
    context.registerView({
      key: 'postal-lookup-try', viewId: 'postal-lookup.view', label: msg('Ausprobieren'), slot: 'plugin',
      render: () => ({ blocks: [{
        type: 'form', submit: { actionId: 'postal-lookup.try', label: t('Nachschlagen') },
        fields: [
          { name: 'plz', label: t('Postleitzahl'), required: true },
          { name: 'country', label: t('Land'), type: 'select', value: 'DE', options: Object.entries(COUNTRIES).map(([value, { name }]) => ({ value, label: t(name) })) },
        ],
      }] }),
      actions: { 'postal-lookup.try': async ({ input }) => {
        try {
          const { orte, bundesland } = await lookup.find(input?.plz, input?.country);
          return { message: `${text(input?.plz)}: ${orte.join(', ')}${bundesland ? ` (${bundesland})` : ''}` };
        } catch (error) { return { errors: [{ path: 'plz', message: (error as Error).message }] }; }
      } },
    });
    context.registerScriptingOperation(
      {
        key: 'org.openehr.postal-lookup.lookup',
        operationId: 'lookup',
        label: msg('PLZ-Nachschlage (Ort/Bundesland)'),
        description: msg('Liefert Ort und Bundesland zu einer Postleitzahl über die offene OpenPLZ API. Gehören mehrere Orte zu einer Postleitzahl, stehen alle in „orte“ und der erste in „ort“.'),
        permissions: ['network:request'],
        inputSchema: {
          type: 'object',
          properties: {
            plz: { type: 'string', description: msg('Postleitzahl') },
            country: { type: 'string', enum: ['DE', 'AT', 'CH', 'LI'], default: 'DE' },
          },
          required: ['plz'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            ort: { type: 'string' },
            bundesland: { type: 'string' },
            land: { type: 'string' },
            orte: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      async ({ data }) => {
        context.requirePermission('network:request');
        const input = (data || {}) as JsonObject;
        try { return { data: { ...await lookup.find(input.plz, input.country) } }; } catch (error) {
          return { errors: [{ path: 'plz', message: (error as Error).message }] };
        }
      },
    );
  },
};

export default plugin;

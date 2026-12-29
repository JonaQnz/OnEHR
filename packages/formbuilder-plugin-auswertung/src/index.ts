import { createHmac, randomBytes } from 'node:crypto';
import type { FormBuilderPlugin, PluginActionContext, PluginActivationContext, PluginRecord, PluginRecordForm, PluginView } from 'plugin-api';
import { exportFile } from './files';
import { buildTables, summary, type Table } from './tables';

export { buildTables, cellsOf, dateOf, localTime, summary } from './tables';
export { csv, exportFile, sheetNames, xlsx } from './files';
export { crc32, zip } from './zip';

export interface AuswertungSettings { patientColumn?: string; includeFreeText?: boolean }
interface Choice { familyId: string; from: string; to: string }

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const EXPORT_TIMEOUT_MS = 90_000;

/** The same person always gets the same pseudonym on this server; without the key it leads back to nobody. */
export const pseudonym = (key: string, record: Pick<PluginRecord, 'patientId' | 'patientNamespace'>) =>
  `P-${createHmac('sha256', key).update(JSON.stringify([record.patientNamespace || '', record.patientId])).digest('hex').slice(0, 12).toUpperCase()}`;

/** Midnight in Germany at the start of a day, `add` days later. */
export function startOfDay(day: string, add = 0): string {
  const [year, month, date] = day.split('-').map(Number);
  const guess = new Date(Date.UTC(year, month - 1, date + add));
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' }).format(guess));
  return new Date(guess.getTime() - hour * 3_600_000).toISOString();
}

function families(forms: readonly PluginRecordForm[]) {
  const found = new Map<string, { id: string; name: string; count: number; formIds: string[] }>();
  for (const form of forms) { // newest first, so the newest name wins
    const family = found.get(form.familyId) || { id: form.familyId, name: form.name, count: 0, formIds: [] };
    family.count += form.count; family.formIds.push(form.id);
    found.set(form.familyId, family);
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, 'de'));
}
const german = (day: string) => day.split('-').reverse().join('.');

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'auswertung', version: '1.0.0', apiVersion: '1.0', name: 'Auswertung (Excel und CSV)',
    description: 'Wertet abgesendete Formulare über alle Patienten hinweg aus und gibt sie als Excel- oder CSV-Datei aus.',
    extensionPoints: ['settings', 'ui'], permissions: ['records:read'],
  },
  activate(context: PluginActivationContext) {
    const settings = () => context.getSettings() as AuswertungSettings;
    // What each administrator is looking at, until the server restarts.
    const choices = new Map<string, Choice>();
    const who = (action: PluginActionContext) => action.userId || '';

    let secret: Promise<string> | undefined;
    const key = () => (secret ||= (async () => {
      const stored = await context.storage.read('pseudonym-key');
      if (typeof stored === 'string' && stored) return stored;
      const made = randomBytes(32).toString('hex');
      await context.storage.write('pseudonym-key', made);
      return made;
    })().catch((error) => { secret = undefined; throw error; }));

    async function load(choice: Choice, action: PluginActionContext, purpose: string): Promise<{ name: string; tables: Table[]; more: boolean } | undefined> {
      const family = families(await context.records.forms()).find((item) => item.id === choice.familyId);
      if (!family) return undefined;
      const definitions = (await Promise.all(family.formIds.map((id) => context.records.definition(id)))).filter((item) => item !== undefined);
      const { records, more } = await context.records.list({
        formIds: family.formIds, ...(choice.from ? { from: startOfDay(choice.from) } : {}), ...(choice.to ? { to: startOfDay(choice.to, 1) } : {}),
      }, { userId: action.userId, purpose });
      const { patientColumn, includeFreeText } = settings();
      const pseudonymKey = await key();
      const patient = patientColumn === 'none' ? undefined : patientColumn === 'number' ? (record: PluginRecord) => record.patientId : (record: PluginRecord) => pseudonym(pseudonymKey, record);
      return { name: family.name, more, tables: buildTables(definitions, records, { patient, freeText: includeFreeText !== false }) };
    }

    async function render(action: PluginActionContext): Promise<PluginView> {
      const forms = families(await context.records.forms());
      const choice = choices.get(who(action));
      const chosen = choice && await load(choice, action, 'Überblick');
      return { blocks: [
        ...(forms.length ? [{
          type: 'form' as const, title: 'Was soll ausgewertet werden?', submit: { actionId: 'auswertung.choose', label: 'Anzeigen', primary: true },
          fields: [
            { name: 'form', label: 'Formular', type: 'select' as const, required: true, value: choice?.familyId, options: forms.map((form) => ({ value: form.id, label: `${form.name} (${form.count}-mal abgesendet)` })) },
            { name: 'from', label: 'Von', type: 'date' as const, value: choice?.from }, { name: 'to', label: 'Bis', type: 'date' as const, value: choice?.to },
          ],
        }] : [{ type: 'text' as const, text: 'Es wurde noch kein Formular abgesendet.' }]),
        ...(chosen ? view(chosen, choice!) : []),
      ] };
    }
    function view({ name, tables, more }: { name: string; tables: Table[]; more: boolean }, choice: Choice) {
      const [main, ...groups] = tables;
      const span = [choice.from && `ab ${german(choice.from)}`, choice.to && `bis ${german(choice.to)}`].filter(Boolean).join(' ');
      if (!main.rows.length) return [{ type: 'text' as const, text: `Zu „${name}“ gibt es ${span ? `${span} ` : ''}keine Dokumente.` }];
      const people = new Set(main.rows.map((row) => row.get('#patient')).filter(Boolean)).size;
      return [
        { type: 'stats' as const, items: [{ label: `Dokumente${span ? ` ${span}` : ''}`, value: main.rows.length }, ...(people ? [{ label: 'Patienten', value: people }] : [])] },
        ...(more ? [{ type: 'text' as const, tone: 'warning' as const, text: `Es gibt mehr Dokumente, als auf einmal ausgewertet werden. Gezeigt werden die ältesten ${main.rows.length}. Bitte den Zeitraum verkleinern.` }] : []),
        ...[main, ...groups.filter((group) => group.rows.length)].map((table, index) => ({
          type: 'table' as const, title: index ? `${table.title} (${table.rows.length} Einträge)` : name, columns: ['Feld', 'Ausgefüllt', 'Ergebnis'], empty: 'Dieses Formular hat keine Felder.',
          rows: summary(table).map((line) => ({ cells: [line.title, `${line.filled} von ${table.rows.length}`, line.text] })),
        })),
        { type: 'buttons' as const, buttons: [{ actionId: 'auswertung.xlsx', label: 'Als Excel laden', primary: true }, { actionId: 'auswertung.csv', label: 'Als CSV laden' }] },
      ];
    }

    const download = (format: 'xlsx' | 'csv') => async (action: PluginActionContext) => {
      const choice = choices.get(who(action));
      const loaded = choice && await load(choice, action, format === 'xlsx' ? 'Excel-Export' : 'CSV-Export');
      if (!loaded) return { errors: [{ path: 'plugin:auswertung', message: 'Bitte zuerst ein Formular wählen und „Anzeigen“ klicken.' }] };
      const file = exportFile(format, loaded.name, loaded.tables, new Date().toISOString().slice(0, 10));
      return { message: `${loaded.tables[0].rows.length === 1 ? 'Ein Dokument' : `${loaded.tables[0].rows.length} Dokumente`} ausgegeben${loaded.more ? ' (nicht alle, bitte den Zeitraum verkleinern)' : ''}. Vor einer Weitergabe Freitextfelder auf Namen prüfen.`, download: file };
    };

    context.registerView({
      key: 'auswertung', viewId: 'auswertung.view', label: 'Auswertung', slot: 'plugin', timeoutMs: EXPORT_TIMEOUT_MS, render,
      actions: {
        'auswertung.choose': async (action) => {
          const from = text(action.input?.from); const to = text(action.input?.to);
          if ((from && !DAY.test(from)) || (to && !DAY.test(to))) return { errors: [{ path: 'plugin:auswertung', message: 'Bitte ein gültiges Datum angeben.' }] };
          if (from && to && from > to) return { errors: [{ path: 'plugin:auswertung', message: '„Von“ liegt nach „Bis“.' }] };
          choices.set(who(action), { familyId: text(action.input?.form), from, to });
          return { message: 'Überblick aktualisiert.' };
        },
        'auswertung.xlsx': { run: download('xlsx'), timeoutMs: EXPORT_TIMEOUT_MS },
        'auswertung.csv': { run: download('csv'), timeoutMs: EXPORT_TIMEOUT_MS },
      },
    });
    context.registerSettingsPanel({
      key: 'auswertung-settings', panelId: 'formbuilder.auswertung.settings', label: 'Auswertung', scope: 'global',
      propertySchema: { type: 'object', properties: {
        patientColumn: {
          type: 'string', title: 'Spalte „Patient“', default: 'pseudonym', enum: ['pseudonym', 'none', 'number'], enumLabels: ['Pseudonym (empfohlen)', 'Weglassen', 'Echte Patientennummer'],
          description: 'Das Pseudonym ist bei derselben Person immer gleich, so lassen sich Verläufe auswerten. Auch pseudonymisierte Werte bleiben personenbezogene Daten.',
        },
        includeFreeText: { type: 'boolean', title: 'Freitextfelder ausgeben', default: true },
      } },
    });
  },
};
export default plugin;

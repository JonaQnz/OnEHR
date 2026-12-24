import type { FormElementLayout } from 'core';
import type { FormBuilderPlugin, PluginActionContext, PluginActionResult } from 'plugin-api';
import { documentSections, readable, type PrintableForm } from './document';
import { renderPdf, undrawable, type PdfInput } from './pdf';

export { documentSections } from './document';
export { printable, renderPdf } from './pdf';

const PLUGIN_ID = 'pdf';
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const GENDER: Record<string, string> = { male: 'männlich', female: 'weiblich', other: 'divers', unknown: 'unbekannt', m: 'männlich', w: 'weiblich', f: 'weiblich', d: 'divers' };
const RECIPIENT = /empfänger|adressat|an \(arzt|überweis(er|ende)/i;

function germanDate(value: string): string {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value;
}

/** A field the person filled in for the address block of the letter, e.g. "Empfänger". */
function recipientField(layout: FormElementLayout): FormElementLayout | undefined {
  if (layout.type !== 'container' && layout.type !== 'form' && (layout.id || layout.name) && RECIPIENT.test(layout.label || layout.name || '')) return layout;
  for (const child of layout.children || []) { const found = recipientField(child); if (found) return found; }
  return undefined;
}

const safeFileName = (value: string) => value.normalize('NFKD').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'Dokument';

export function pdfInput(kind: PdfInput['kind'], context: Pick<PluginActionContext, 'form' | 'data' | 'metadata'>, settings: Record<string, unknown>, date = new Date()): PdfInput {
  const form = context.form as unknown as PrintableForm;
  if (!form?.layout) throw new Error('Das Formular fehlt. Bitte die Seite neu laden.');
  const values = { ...record(context.data) };
  const metadata = record(context.metadata);
  const letterhead = record(settings.letterhead);
  const signature = record(settings.signature);
  const patient = record(metadata.patient);

  let recipient: string | undefined;
  if (kind === 'letter') {
    const field = recipientField(form.layout);
    const id = field && (field.id || field.name)!;
    if (field && id) { recipient = readable(field, values[id]) || undefined; delete values[id]; }
  }
  const name = text(patient.name) || [text(patient.firstName), text(patient.lastName)].filter(Boolean).join(' ');
  const status = text(metadata.status);
  return {
    kind,
    title: kind === 'letter' ? `${text(settings.letterTitle) || 'Arztbrief'}: ${form.name || 'Dokument'}` : form.name || 'Formular',
    letterhead: { organisation: text(letterhead.organisation), department: text(letterhead.department), address: text(letterhead.address), contact: text(letterhead.contact) },
    signature: { name: text(signature.name), role: text(signature.role), place: text(signature.place) },
    footer: text(settings.footer),
    patient: name || patient.birthDate || patient.identifier ? {
      name, birthDate: text(patient.birthDate) && germanDate(text(patient.birthDate)),
      gender: GENDER[text(patient.gender).toLowerCase()] || text(patient.gender), identifier: text(patient.identifier),
    } : undefined,
    recipient,
    draft: Boolean(status) && !['submitted', 'committed', 'completed'].includes(status),
    date,
    sections: documentSections(form, values, { includeEmpty: settings.includeEmpty === true }),
  };
}

const SAMPLE = {
  form: { name: 'Beispielbericht', layout: { type: 'form', children: [
    { type: 'input-text', id: 'recipient', label: 'Empfänger' },
    { type: 'container', id: 'findings', label: 'Befund', children: [{ type: 'input-text', id: 'reason', label: 'Anlass' }, { type: 'input-text', id: 'result', label: 'Beurteilung' }] },
  ] } },
  data: { recipient: 'Praxis Dr. Beispiel\nMusterweg 1\n12345 Musterstadt', reason: 'Vorsorgeuntersuchung', result: 'Unauffälliger Befund. Dieser Text ist ein Beispiel.' },
  metadata: { status: 'submitted', patient: { firstName: 'Erika', lastName: 'Beispiel', birthDate: '1980-01-31', gender: 'female', identifier: 'BEISPIEL-1' } },
};

async function createPdf(kind: PdfInput['kind'], context: PluginActionContext, settings: Record<string, unknown>): Promise<PluginActionResult> {
  const input = pdfInput(kind, context, settings);
  const bytes = await renderPdf(input);
  const stamp = input.date.toISOString().slice(0, 10);
  const missing = undrawable(JSON.stringify(input));
  return {
    message: `${kind === 'letter' ? 'Arztbrief' : 'PDF'} ist erstellt${input.draft ? ' (als Entwurf markiert, weil das Formular noch nicht abgesendet ist)' : ''}.${missing.length ? ` Achtung: Diese Zeichen kann das PDF nicht darstellen, dort steht „?“: ${missing.slice(0, 20).join(' ')}` : ''}`,
    download: { fileName: `${safeFileName(input.title)}_${stamp}.pdf`, mediaType: 'application/pdf', base64: Buffer.from(bytes).toString('base64') },
  };
}

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: PLUGIN_ID,
    version: '1.0.0',
    apiVersion: '1.0',
    name: 'PDF und Druck',
    description: 'Erstellt aus einem ausgefüllten Formular ein PDF oder einen Arztbrief mit Briefkopf und Unterschriftsfeld.',
    extensionPoints: ['settings', 'runtime', 'ui'],
    permissions: ['patient:read'],
  },
  activate(context) {
    context.registerSettingsPanel({
      key: 'pdf-letterhead',
      panelId: 'formbuilder.pdf.letterhead',
      label: 'PDF und Druck',
      scope: 'global',
      propertySchema: {
        type: 'object',
        properties: {
          letterhead: {
            type: 'object', title: 'Briefkopf',
            properties: {
              organisation: { type: 'string', title: 'Einrichtung', description: 'z. B. Praxis Dr. Muster oder Klinikum Musterstadt' },
              department: { type: 'string', title: 'Abteilung oder Fachrichtung' },
              address: { type: 'string', format: 'textarea', title: 'Anschrift', description: 'Eine Angabe pro Zeile.' },
              contact: { type: 'string', title: 'Kontakt', description: 'z. B. Tel. 030 123456 · praxis@example.de' },
            },
          },
          signature: {
            type: 'object', title: 'Unterschrift',
            properties: {
              name: { type: 'string', title: 'Name unter der Unterschrift', description: 'Leer lassen, wenn jedes Dokument von Hand unterschrieben wird.' },
              role: { type: 'string', title: 'Funktion', description: 'z. B. Fachärztin für Innere Medizin' },
              place: { type: 'string', title: 'Ort', description: 'Steht vor dem Datum.' },
            },
          },
          letterTitle: { type: 'string', title: 'Betreff des Arztbriefs', default: 'Arztbrief' },
          footer: { type: 'string', format: 'textarea', title: 'Fußzeile', description: 'z. B. Bankverbindung oder Hinweis zur Schweigepflicht. Leer: Einrichtung und Titel.' },
          includeEmpty: { type: 'boolean', title: 'Leere Felder mit drucken', default: false },
        },
      },
    });
    context.registerRuntimeAction({ key: 'pdf-form', actionId: 'pdf.form', label: 'Formular als PDF', placement: 'toolbar', readsOnly: true });
    context.registerRuntimeAction({ key: 'pdf-letter', actionId: 'pdf.letter', label: 'Arztbrief als PDF', placement: 'toolbar', readsOnly: true });
    const sample = (kind: PdfInput['kind']) => async () => ({ ...await createPdf(kind, SAMPLE as unknown as PluginActionContext, context.getSettings()), message: 'Das Beispiel ist erstellt.' });
    context.registerView({
      key: 'pdf-preview', viewId: 'pdf.preview', label: 'Vorschau', slot: 'plugin',
      render: () => {
        const { organisation, address } = record(context.getSettings().letterhead);
        return { blocks: [
          text(organisation) && text(address) ? { type: 'text', text: 'So sehen Ausdrucke mit den gespeicherten Einstellungen aus. Der Inhalt ist erfunden.' }
            : { type: 'text', tone: 'warning', text: 'Im Briefkopf fehlt noch die Einrichtung oder die Anschrift. Unten eintragen und speichern.' },
          { type: 'buttons', buttons: [{ actionId: 'pdf.sample-letter', label: 'Beispiel-Arztbrief' }, { actionId: 'pdf.sample-form', label: 'Beispiel-Formular' }] },
        ] };
      },
      actions: { 'pdf.sample-letter': sample('letter'), 'pdf.sample-form': sample('form') },
    });
    context.registerAction('pdf.form', (action) => createPdf('form', action, context.getSettings()));
    context.registerAction('pdf.letter', (action) => createPdf('letter', action, context.getSettings()));
  },
};

export default plugin;

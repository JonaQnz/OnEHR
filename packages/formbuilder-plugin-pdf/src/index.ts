import { msg, t } from 'plugin-api';
import { shownDay } from './document';
import type { FormElementLayout } from 'core';
import type { FormBuilderPlugin, PluginActionContext, PluginActionResult } from 'plugin-api';
import { documentSections, readable, type PrintableForm } from './document';
import { renderPdf, undrawable, type PdfInput } from './pdf';

export { documentSections } from './document';
export { printable, renderPdf } from './pdf';

const PLUGIN_ID = 'pdf';
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const GENDER: Record<string, string> = { male: msg('männlich'), female: msg('weiblich'), other: msg('divers'), unknown: msg('unbekannt'), m: msg('männlich'), w: msg('weiblich'), f: msg('weiblich'), d: msg('divers') };
const RECIPIENT = /empfänger|adressat|an \(arzt|überweis(er|ende)/i;

/** A field the person filled in for the address block of the letter, e.g. "Empfänger". */
function recipientField(layout: FormElementLayout): FormElementLayout | undefined {
  if (layout.type !== 'container' && layout.type !== 'form' && (layout.id || layout.name) && RECIPIENT.test(layout.label || layout.name || '')) return layout;
  for (const child of layout.children || []) { const found = recipientField(child); if (found) return found; }
  return undefined;
}

const safeFileName = (value: string) => value.normalize('NFKD').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || t('Dokument');

export function pdfInput(kind: PdfInput['kind'], context: Pick<PluginActionContext, 'form' | 'data' | 'metadata'>, settings: Record<string, unknown>, date = new Date()): PdfInput {
  const form = context.form as unknown as PrintableForm;
  if (!form?.layout) throw new Error(t('Das Formular fehlt. Bitte die Seite neu laden.'));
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
    title: kind === 'letter' ? `${text(settings.letterTitle) || t('Arztbrief')}: ${form.name || t('Dokument')}` : form.name || t('Formular'),
    letterhead: { organisation: text(letterhead.organisation), department: text(letterhead.department), address: text(letterhead.address), contact: text(letterhead.contact) },
    signature: { name: text(signature.name), role: text(signature.role), place: text(signature.place) },
    footer: text(settings.footer),
    patient: name || patient.birthDate || patient.identifier ? {
      name, birthDate: text(patient.birthDate) && shownDay(text(patient.birthDate)),
      gender: t(GENDER[text(patient.gender).toLowerCase()] || text(patient.gender)), identifier: text(patient.identifier),
    } : undefined,
    recipient,
    draft: Boolean(status) && !['submitted', 'committed', 'completed'].includes(status),
    date,
    sections: documentSections(form, values, { includeEmpty: settings.includeEmpty === true }),
  };
}

const sample = () => ({
  form: { name: t('Beispielbericht'), layout: { type: 'form', children: [
    { type: 'input-text', id: 'recipient', label: t('Empfänger') },
    { type: 'container', id: 'findings', label: t('Befund'), children: [{ type: 'input-text', id: 'reason', label: t('Anlass') }, { type: 'input-text', id: 'result', label: t('Beurteilung') }] },
  ] } },
  data: { recipient: t('Praxis Dr. Beispiel\nMusterweg 1\n12345 Musterstadt'), reason: t('Vorsorgeuntersuchung'), result: t('Unauffälliger Befund. Dieser Text ist ein Beispiel.') },
  metadata: { status: 'submitted', patient: { firstName: t('Erika'), lastName: t('Beispiel'), birthDate: '1980-01-31', gender: 'female', identifier: t('BEISPIEL-1') } },
});

async function createPdf(kind: PdfInput['kind'], context: PluginActionContext, settings: Record<string, unknown>): Promise<PluginActionResult> {
  const input = pdfInput(kind, context, settings);
  const bytes = await renderPdf(input);
  const stamp = input.date.toISOString().slice(0, 10);
  const missing = undrawable(JSON.stringify(input));
  return {
    message: t('{value} ist erstellt{value2}.{value3}', { value: kind === 'letter' ? t('Arztbrief') : 'PDF', value2: input.draft ? t(' (als Entwurf markiert, weil das Formular noch nicht abgesendet ist)') : '', value3: missing.length ? t(' Achtung: Diese Zeichen kann das PDF nicht darstellen, dort steht „?“: {missing}', { missing: missing.slice(0, 20).join(' ') }) : '' }),
    download: { fileName: `${safeFileName(input.title)}_${stamp}.pdf`, mediaType: 'application/pdf', base64: Buffer.from(bytes).toString('base64') },
  };
}

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: PLUGIN_ID,
    version: '1.0.0',
    apiVersion: '1.0',
    name: msg('PDF und Druck'),
    description: msg('Erstellt aus einem ausgefüllten Formular ein PDF oder einen Arztbrief mit Briefkopf und Unterschriftsfeld.'),
    extensionPoints: ['settings', 'runtime', 'ui'],
    permissions: ['patient:read'],
  },
  activate(context) {
    context.registerSettingsPanel({
      key: 'pdf-letterhead',
      panelId: 'formbuilder.pdf.letterhead',
      label: msg('PDF und Druck'),
      scope: 'global',
      propertySchema: {
        type: 'object',
        properties: {
          letterhead: {
            type: 'object', title: msg('Briefkopf'),
            properties: {
              organisation: { type: 'string', title: msg('Einrichtung'), description: msg('z. B. Praxis Dr. Muster oder Klinikum Musterstadt') },
              department: { type: 'string', title: msg('Abteilung oder Fachrichtung') },
              address: { type: 'string', format: 'textarea', title: msg('Anschrift'), description: msg('Eine Angabe pro Zeile.') },
              contact: { type: 'string', title: msg('Kontakt'), description: msg('z. B. Tel. 030 123456 · praxis@example.de') },
            },
          },
          signature: {
            type: 'object', title: msg('Unterschrift'),
            properties: {
              name: { type: 'string', title: msg('Name unter der Unterschrift'), description: msg('Leer lassen, wenn jedes Dokument von Hand unterschrieben wird.') },
              role: { type: 'string', title: msg('Funktion'), description: msg('z. B. Fachärztin für Innere Medizin') },
              place: { type: 'string', title: msg('Ort'), description: msg('Steht vor dem Datum.') },
            },
          },
          letterTitle: { type: 'string', title: msg('Betreff des Arztbriefs'), default: msg('Arztbrief') },
          footer: { type: 'string', format: 'textarea', title: msg('Fußzeile'), description: msg('z. B. Bankverbindung oder Hinweis zur Schweigepflicht. Leer: Einrichtung und Titel.') },
          includeEmpty: { type: 'boolean', title: msg('Leere Felder mit drucken'), default: false },
        },
      },
    });
    context.registerRuntimeAction({ key: 'pdf-form', actionId: 'pdf.form', label: msg('Formular als PDF'), placement: 'toolbar', readsOnly: true });
    context.registerRuntimeAction({ key: 'pdf-letter', actionId: 'pdf.letter', label: msg('Arztbrief als PDF'), placement: 'toolbar', readsOnly: true });
    const example = (kind: PdfInput['kind']) => async () => ({ ...await createPdf(kind, sample() as unknown as PluginActionContext, context.getSettings()), message: t('Das Beispiel ist erstellt.') });
    context.registerView({
      key: 'pdf-preview', viewId: 'pdf.preview', label: msg('Vorschau'), slot: 'plugin',
      render: () => {
        const { organisation, address } = record(context.getSettings().letterhead);
        return { blocks: [
          text(organisation) && text(address) ? { type: 'text', text: t('So sehen Ausdrucke mit den gespeicherten Einstellungen aus. Der Inhalt ist erfunden.') }
            : { type: 'text', tone: 'warning', text: t('Im Briefkopf fehlt noch die Einrichtung oder die Anschrift. Unten eintragen und speichern.') },
          { type: 'buttons', buttons: [{ actionId: 'pdf.sample-letter', label: t('Beispiel-Arztbrief') }, { actionId: 'pdf.sample-form', label: t('Beispiel-Formular') }] },
        ] };
      },
      actions: { 'pdf.sample-letter': example('letter'), 'pdf.sample-form': example('form') },
    });
    context.registerAction('pdf.form', (action) => createPdf('form', action, context.getSettings()));
    context.registerAction('pdf.letter', (action) => createPdf('letter', action, context.getSettings()));
  },
};

export default plugin;

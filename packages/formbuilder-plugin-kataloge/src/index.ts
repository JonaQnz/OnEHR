import type { FormBuilderPlugin, TerminologySource, TerminologySourceContent } from 'plugin-api';
import { readAlphaId } from './alphaId';
import { ALPHA_ID_FILES, BFARM, BfarmClient, DOWNLOADS, OPS_FILES } from './bfarm';
import { readLoinc } from './loinc';
import { readOps } from './ops';
import { isZip, zipEntries } from './zip';

export { readOps } from './ops';
export { readAlphaId, readAlphaIdText } from './alphaId';
export { readLoinc } from './loinc';

const BFARM_TERMS = { label: 'Downloadbedingungen des BfArM', url: `${BFARM}/DE/Kodiersysteme/Services/Downloads/hinweise_downloads.html` };
// Credit from the appendix of BfArM's terms, § 63 UrhG.
const BFARM_CREDIT = 'Herausgegeben vom Bundesinstitut für Arzneimittel und Medizinprodukte (BfArM) im Auftrag des Bundesministeriums für Gesundheit (BMG). '
  + 'Die Erstellung erfolgt unter Verwendung der maschinenlesbaren Fassung des Bundesinstituts für Arzneimittel und Medizinprodukte (BfArM).';
// The notice the LOINC licence requires with every copy.
const LOINC_NOTICE = 'This material contains content from LOINC (http://loinc.org). LOINC is copyright © Regenstrief Institute, Inc. and the Logical Observation Identifiers Names and Codes (LOINC) Committee and is available at no cost under the license at http://loinc.org/license. LOINC® is a registered United States trademark of Regenstrief Institute, Inc.';

const asBuffer = (file: Uint8Array) => Buffer.from(file.buffer, file.byteOffset, file.byteLength);

function xmlText(bytes: Buffer): string {
  const encoding = bytes.toString('latin1', 0, 200).match(/^[^<]*<\?xml[^>]*encoding=["']([\w-]+)["']/)?.[1] || 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { throw new Error('Die Zeichen der Datei lassen sich nicht lesen.'); }
}

/** The ZIP as BfArM ships it, or the XML file from it. */
export function readOpsFile(file: Uint8Array): TerminologySourceContent {
  let xml = asBuffer(file);
  if (isZip(xml)) {
    const claml = zipEntries(xml).filter((entry) => /\.xml$/i.test(entry.name)).map((entry) => entry.read()).find((content) => content.subarray(0, 4000).includes('<ClaML'));
    if (!claml) throw new Error('In der ZIP-Datei steckt keine ClaML-Datei. Gebraucht wird „OPS … Systematik ClaML/XML“.');
    xml = claml;
  } else if (!/^\s*</.test(xml.toString('latin1', 0, 100).replace(/^\u00ef\u00bb\u00bf/, ''))) throw new Error('Das ist weder eine ZIP- noch eine XML-Datei.');
  const { version, preliminary, concepts } = readOps(xmlText(xml));
  return {
    version: preliminary ? `${version}-vorab` : version, concepts, copyright: BFARM_CREDIT,
    notes: preliminary ? ['Das ist eine Vorabfassung. Sie ist nicht zum Kodieren bestimmt.'] : [],
  };
}

export function readAlphaIdFile(file: Uint8Array): TerminologySourceContent {
  const { version, concepts, inactive, orpha } = readAlphaId(asBuffer(file));
  return {
    version, concepts, copyright: `${BFARM_CREDIT} Die Orpha-Kennnummern stammen aus Orphanet (www.orpha.net).`,
    notes: [
      `${inactive.toLocaleString('de-DE')} ältere Einträge sind nicht mehr gültig. Sie sind als inaktiv eingespielt, damit alte Codes lesbar bleiben.`,
      ...(orpha ? [`${orpha.toLocaleString('de-DE')} Einträge tragen eine Orpha-Kennnummer.`] : []),
    ],
  };
}

export function readLoincFile(file: Uint8Array): TerminologySourceContent {
  const { version, concepts, german, inactive } = readLoinc(asBuffer(file));
  return {
    version, concepts, copyright: LOINC_NOTICE,
    notes: [
      german ? `${german.toLocaleString('de-DE')} Codes tragen den deutschen Text der Sprachvariante, die übrigen den englischen.` : 'Die Datei enthält keine deutsche Sprachvariante. Alle Texte sind englisch.',
      `${inactive.toLocaleString('de-DE')} veraltete oder nicht mehr empfohlene Codes sind als inaktiv eingespielt.`,
    ],
  };
}

function bfarmSource(client: BfarmClient, read: (file: Uint8Array) => TerminologySourceContent, details: Pick<TerminologySource, 'id' | 'label' | 'description' | 'namespace' | 'bindingId'> & { hint: string }): TerminologySource {
  return {
    id: details.id, label: details.label, description: details.description, namespace: details.namespace, bindingId: details.bindingId,
    terms: BFARM_TERMS,
    manual: { url: DOWNLOADS, hint: details.hint },
    listVersions: async () => (await client.offers()).map(({ url: _url, ...version }) => version),
    download: async (version) => {
      const content = read(await client.download(version));
      if (content.version !== version) throw new Error(`Geliefert wurde die Version ${content.version} statt ${version}.`);
      return content;
    },
    read: async (file) => read(file),
  };
}

export const opsSource = (client = new BfarmClient(OPS_FILES)) => bfarmSource(client, readOpsFile, {
  id: 'ops', label: 'OPS',
  description: 'Operationen- und Prozedurenschlüssel, herausgegeben vom BfArM. Eingespielt werden alle kodierbaren Codes, auch die mit Zusatzstelle.',
  namespace: 'http://fhir.de/CodeSystem/bfarm/ops', bindingId: 'http://fhir.de/ValueSet/bfarm/ops',
  hint: 'OPS … Systematik ClaML / XML (ZIP)',
});

export const alphaIdSource = (client = new BfarmClient(ALPHA_ID_FILES)) => bfarmSource(client, readAlphaIdFile, {
  id: 'alpha-id-se', label: 'Alpha-ID-SE',
  description: 'Diagnosentexte mit stabiler Kennung und ihren ICD-10-GM-Codes, auch für Seltene Erkrankungen (ORPHAcode). Herausgegeben vom BfArM.',
  namespace: 'http://fhir.de/CodeSystem/bfarm/alpha-id', bindingId: 'http://fhir.de/ValueSet/bfarm/alpha-id',
  hint: 'Alpha-ID-SE … EDV-Fassung TXT (CSV) (ZIP)',
});

export const loincSource = (): TerminologySource => ({
  id: 'loinc', label: 'LOINC',
  description: 'Codes für Laborwerte und klinische Beobachtungen. Die Datei gibt es nach kostenloser Anmeldung auf loinc.org; hier wird sie hochgeladen.',
  namespace: 'http://loinc.org', bindingId: 'http://loinc.org/vs',
  terms: { label: 'LOINC-Lizenz', url: 'https://loinc.org/license/' },
  manual: { url: 'https://loinc.org/downloads/', hint: 'LOINC Table File (CSV)' },
  uploadOnly: true,
  listVersions: async () => [],
  download: async () => { throw new Error('LOINC lässt sich nur nach Anmeldung auf loinc.org laden. Bitte die Datei dort herunterladen und hier hochladen.'); },
  read: async (file) => readLoincFile(file),
});

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'kataloge',
    version: '1.0.0',
    apiVersion: '1.0',
    name: 'Kataloge: OPS, Alpha-ID-SE und LOINC',
    description: 'Spielt OPS, Alpha-ID-SE und LOINC in den Terminologieserver ein. Zu finden unter „Terminologien“.',
    extensionPoints: ['terminology'],
    permissions: ['network:request'],
  },
  activate(context) {
    context.registerTerminologySource(opsSource());
    context.registerTerminologySource(alphaIdSource());
    context.registerTerminologySource(loincSource());
  },
};

export default plugin;

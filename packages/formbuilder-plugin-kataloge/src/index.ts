import type { FormBuilderPlugin, TerminologySource, TerminologySourceContent } from 'plugin-api';
import { readAlphaId } from './alphaId';
import { ATC_PAGE, readAtc, WidoClient } from './atc';
import { ALPHA_ID_FILES, BFARM, BfarmClient, DOWNLOADS, ICDO_FILES, ICF_FILES, OPS_FILES } from './bfarm';
import { readIcdO } from './icdo';
import { readIcf } from './icf';
import { readLoinc } from './loinc';
import { readOps } from './ops';
import { isZip, zipEntries } from './zip';

export { readOps } from './ops';
export { readAlphaId, readAlphaIdText } from './alphaId';
export { readLoinc } from './loinc';
export { readAtc } from './atc';
export { readIcf } from './icf';
export { readIcdO } from './icdo';

const BFARM_TERMS = { label: 'Downloadbedingungen des BfArM', url: `${BFARM}/DE/Kodiersysteme/Services/Downloads/hinweise_downloads.html` };
// Credit from the appendix of BfArM's terms, § 63 UrhG.
const BFARM_CREDIT = 'Herausgegeben vom Bundesinstitut für Arzneimittel und Medizinprodukte (BfArM) im Auftrag des Bundesministeriums für Gesundheit (BMG). '
  + 'Die Erstellung erfolgt unter Verwendung der maschinenlesbaren Fassung des Bundesinstituts für Arzneimittel und Medizinprodukte (BfArM).';
// Wording from the terms that come with each file ("In jedes elektronische Dokument ist aufzunehmen").
const ICF_CREDIT = 'ICF-Kodes, -Begriffe und -Texte © Weltgesundheitsorganisation, übersetzt und herausgegeben durch das Deutsche Institut für Medizinische Dokumentation und Information von der International classification of functioning, disability and health – ICF, herausgegeben durch die Weltgesundheitsorganisation. '
  + 'Die Erstellung erfolgt unter Verwendung der maschinenlesbaren Fassung des Deutschen Instituts für Medizinische Dokumentation und Information (DIMDI). '
  + 'Die ICF muss so genutzt werden, wie in der Klassifikation und in der Einführung und in den Anhängen zur ICF beschrieben. Die Nutzung muss insbesondere gemäß der in Anhang 3 „Mögliche Verwendung der Liste der Aktivitäten und Partizipationen“ als Option 4 „Verwendung der gleichen Domänen sowohl für die Aktivitäten als auch für Partizipation [Teilhabe] mit einer umfänglichen Überlappung der Domänen“ beschriebenen Weise erfolgen. '
  + 'Die Beurteilungsmerkmale sind entsprechend Anhang 2 „Kodierungsleitlinien für die ICF“ anzuwenden, Skala und prozentuale Bereiche dürfen ohne Genehmigung der WHO nicht geändert werden.';
const ICDO_CREDIT = 'ICD-O-3-Kodes, -Begriffe und -Texte © Bundesinstitut für Arzneimittel und Medizinprodukte (BfArM), übersetzt von der International classification of diseases for oncology, 3rd edition – ICD-O-3, herausgegeben durch die Weltgesundheitsorganisation. '
  + 'Die Erstellung erfolgt unter Verwendung der maschinenlesbaren Fassung des Bundesinstituts für Arzneimittel und Medizinprodukte (BfArM). '
  + 'Die ICD-O-3 muss so genutzt werden, wie in der Klassifikation und in den einführenden Kapiteln und in den Anhängen zur ICD-O-3 beschrieben.';
const ATC_CREDIT = 'Amtliche Fassung der ATC-Klassifikation, herausgegeben vom Bundesinstitut für Arzneimittel und Medizinprodukte (BfArM), erstellt vom Wissenschaftlichen Institut der AOK (WIdO). Beruht auf dem „ATC Index with DDDs“ des WHO Collaborating Centre for Drug Statistics Methodology. '
  + 'Urheberrechtlich geschütztes Eigentum des WIdO im AOK-Bundesverband; Vervielfältigung und Verbreitung, auch von Teilen, nur mit Genehmigung des AOK-Bundesverbandes.';
// The notice the LOINC licence requires with every copy.
const LOINC_NOTICE = 'This material contains content from LOINC (http://loinc.org). LOINC is copyright © Regenstrief Institute, Inc. and the Logical Observation Identifiers Names and Codes (LOINC) Committee and is available at no cost under the license at http://loinc.org/license. LOINC® is a registered United States trademark of Regenstrief Institute, Inc.';

const asBuffer = (file: Uint8Array) => Buffer.from(file.buffer, file.byteOffset, file.byteLength);

function xmlText(bytes: Buffer): string {
  const encoding = bytes.toString('latin1', 0, 200).match(/^[^<]*<\?xml[^>]*encoding=["']([\w-]+)["']/)?.[1] || 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { throw new Error('Die Zeichen der Datei lassen sich nicht lesen.'); }
}

/** The ClaML in the ZIP as BfArM ships it, or the XML file from it. */
function clamlText(file: Uint8Array, wanted: string): string {
  const bytes = asBuffer(file);
  if (isZip(bytes)) {
    const claml = zipEntries(bytes).filter((entry) => /\.xml$/i.test(entry.name)).map((entry) => entry.read()).find((content) => content.subarray(0, 4000).includes('<ClaML'));
    if (!claml) throw new Error(`In der ZIP-Datei steckt keine ClaML-Datei. Gebraucht wird „${wanted}“.`);
    return xmlText(claml);
  }
  if (!/^\s*</.test(bytes.toString('latin1', 0, 100).replace(/^\u00ef\u00bb\u00bf/, ''))) throw new Error('Das ist weder eine ZIP- noch eine XML-Datei.');
  return xmlText(bytes);
}

export function readOpsFile(file: Uint8Array): TerminologySourceContent {
  const { version, preliminary, concepts } = readOps(clamlText(file, 'OPS … Systematik ClaML/XML'));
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

export function readIcfFile(file: Uint8Array): TerminologySourceContent {
  return {
    ...readIcf(clamlText(file, 'ICF 2005 ClaML / XML-Fassung')), copyright: ICF_CREDIT,
    notes: ['Beurteilungsmerkmale wie in „d450.2“ gehören nicht zum Code. Dafür im Formular ein eigenes Feld vorsehen.'],
  };
}

export function readIcdOFile(file: Uint8Array): TerminologySourceContent {
  const { version, concepts, topography, morphology } = readIcdO(clamlText(file, 'ICD-O-3 … Systematiken ClaML / XML'));
  return {
    version, concepts, copyright: ICDO_CREDIT,
    notes: [
      `Enthalten sind ${topography.toLocaleString('de-DE')} Codes zur Topographie (z. B. C50.4) und ${morphology.toLocaleString('de-DE')} zur Morphologie (z. B. 8500/3) in einer gemeinsamen Liste.`,
      'Gesucht wird nach dem Code und dem Haupttext. Synonyme aus der ICD-O-3 sind nicht enthalten.',
    ],
  };
}

export function readAtcFile(file: Uint8Array): TerminologySourceContent {
  const { version, concepts, substances } = readAtc(asBuffer(file));
  return {
    version, concepts, copyright: ATC_CREDIT,
    notes: [`Enthalten sind ${substances.toLocaleString('de-DE')} Wirkstoffe und ${(concepts.length - substances).toLocaleString('de-DE')} Gruppen. Tagesdosen (DDD) sind nicht enthalten.`],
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

export const icfSource = (client = new BfarmClient(ICF_FILES)) => bfarmSource(client, readIcfFile, {
  id: 'icf', label: 'ICF',
  description: 'Funktionsfähigkeit, Behinderung und Gesundheit, z. B. für Reha und Pflege. Deutsche Fassung 2005 vom BfArM. Eingespielt werden die Kategorien ab der zweiten Ebene (z. B. b280, d450).',
  namespace: 'http://hl7.org/fhir/sid/icf', bindingId: 'http://fhir.de/ValueSet/bfarm/icf',
  hint: 'ICF 2005 ClaML / XML-Fassung (ZIP)',
});

export const icdOSource = (client = new BfarmClient(ICDO_FILES)) => bfarmSource(client, readIcdOFile, {
  id: 'icd-o-3', label: 'ICD-O-3',
  description: 'Lokalisation und Gewebetyp von Tumoren (Topographie und Morphologie). Zweite Revision 2019, herausgegeben vom BfArM.',
  namespace: 'http://terminology.hl7.org/CodeSystem/icd-o-3', bindingId: 'http://fhir.de/ValueSet/bfarm/icd-o-3',
  hint: 'ICD-O-3 Zweite Revision 2019 Systematiken ClaML / XML (ZIP)',
});

export const atcSource = (client = new WidoClient()): TerminologySource => ({
  id: 'atc', label: 'ATC',
  description: 'Amtliche deutsche Klassifikation der Arzneimittel nach Wirkstoffen und Gruppen, jährlich vom WIdO im Auftrag des BfArM. Das WIdO verlangt für Vervielfältigungen eine Genehmigung des AOK-Bundesverbandes: vor dem Einspielen klären, ob die eigene Nutzung abgedeckt ist.',
  namespace: 'http://fhir.de/CodeSystem/bfarm/atc', bindingId: 'http://fhir.de/ValueSet/bfarm/atc',
  terms: { label: 'Hinweise des WIdO zur ATC-Klassifikation (Urheberrechte: erstes Blatt der Excel-Datei)', url: ATC_PAGE },
  manual: { url: ATC_PAGE, hint: 'Die aktuelle amtliche ATC-Klassifikation mit Tagesdosen (ZIP)' },
  listVersions: async () => (await client.offers()).map(({ url: _url, ...version }) => version),
  download: async (version) => {
    const content = readAtcFile(await client.download(version));
    if (content.version !== version) throw new Error(`Geliefert wurde die Version ${content.version} statt ${version}.`);
    return content;
  },
  read: async (file) => readAtcFile(file),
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
    version: '1.1.0',
    apiVersion: '1.0',
    name: 'Kataloge: OPS, ATC, ICF, ICD-O-3, Alpha-ID-SE und LOINC',
    description: 'Spielt OPS, ATC, ICF, ICD-O-3, Alpha-ID-SE und LOINC in den Terminologieserver ein. Zu finden unter „Terminologien“.',
    extensionPoints: ['terminology'],
    permissions: ['network:request'],
  },
  activate(context) {
    context.registerTerminologySource(opsSource());
    context.registerTerminologySource(atcSource());
    context.registerTerminologySource(icfSource());
    context.registerTerminologySource(icdOSource());
    context.registerTerminologySource(alphaIdSource());
    context.registerTerminologySource(loincSource());
  },
};

export default plugin;

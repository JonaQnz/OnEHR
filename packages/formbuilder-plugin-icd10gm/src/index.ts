import { msg, t } from 'plugin-api';
import type { FormBuilderPlugin, TerminologySource, TerminologySourceContent } from 'plugin-api';
import { BFARM, BfarmClient, DOWNLOADS } from './bfarm';
import { readClaml } from './claml';
import { readDtd, readXsd, type Schema } from './schema';
import { isZip, zipEntries, type ZipEntry } from './zip';

// Credit from the appendix of BfArM's terms, § 63 UrhG.
const COPYRIGHT = 'Herausgegeben vom Bundesinstitut für Arzneimittel und Medizinprodukte (BfArM) im Auftrag des Bundesministeriums für Gesundheit (BMG). '
  + 'Die Erstellung erfolgt unter Verwendung der maschinenlesbaren Fassung des Bundesinstituts für Arzneimittel und Medizinprodukte (BfArM). '
  + 'Die Ausgabe beruht auf der ICD-10 (© Weltgesundheitsorganisation (WHO) 1992) und der ICD-10-AM, First Edition (© Commonwealth of Australia 1998).';

function xmlText(bytes: Buffer): string {
  const encoding = bytes.toString('latin1', 0, 200).match(/^[^<]*<\?xml[^>]*encoding=["']([\w-]+)["']/)?.[1] || 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { throw new Error(t('Die Zeichen der Datei lassen sich nicht lesen.')); }
}

function schemaFrom(entries: ZipEntry[]): Schema | undefined {
  const pick = (pattern: RegExp) => entries.find((entry) => pattern.test(entry.name));
  const xsd = pick(/claml[^/]*\.xsd$/i);
  const dtd = pick(/claml[^/]*\.dtd$/i);
  for (const [file, read] of [[xsd, readXsd], [dtd, readDtd]] as const) {
    if (!file) continue;
    try { const schema = read(xmlText(file.read())); if (schema.has('ClaML') && schema.has('Class')) return schema; } catch { /* try the other one */ }
  }
  return undefined;
}

/** The ZIP as BfArM ships it, or the XML file from it. */
export function readIcd10gm(file: Uint8Array): TerminologySourceContent {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  let xml = bytes; let schema: Schema | undefined;
  if (isZip(bytes)) {
    const entries = zipEntries(bytes);
    const claml = entries.filter((entry) => /\.xml$/i.test(entry.name)).map((entry) => entry.read()).find((content) => content.subarray(0, 4000).includes('<ClaML'));
    if (!claml) throw new Error(t('In der ZIP-Datei steckt keine ClaML-Datei. Gebraucht wird „ICD-10-GM … Systematik ClaML/XML“.'));
    xml = claml; schema = schemaFrom(entries);
  } else if (!/^\s*</.test(bytes.toString('latin1', 0, 100).replace(/^\u00ef\u00bb\u00bf/, ''))) throw new Error(t('Das ist weder eine ZIP- noch eine XML-Datei.'));
  const { version, preliminary, concepts, deviations } = readClaml(xmlText(xml), schema);
  return {
    version: preliminary ? `${version}-vorab` : version, concepts, copyright: COPYRIGHT,
    notes: [
      ...(preliminary ? [t('Das ist eine Vorabfassung. Sie ist nicht zum Kodieren bestimmt.')] : []),
      ...(schema ? [] : [t('Der Datei liegt kein lesbares Schema bei. Geprüft wurden nur Aufbau und Verweise.')]),
      ...(deviations.length ? [t('Die Datei weicht vom mitgelieferten Schema ab: {deviations}{value}.', { deviations: deviations.slice(0, 5).join('; '), value: deviations.length > 5 ? ' …' : '' })] : []),
    ],
  };
}

export function icd10gmSource(client = new BfarmClient()): TerminologySource {
  return {
    id: 'icd10gm',
    label: 'ICD-10-GM',
    description: msg('Amtliche Diagnosenklassifikation, herausgegeben vom BfArM. Eingespielt werden alle Codes, mit denen kodiert werden darf.'),
    namespace: 'http://fhir.de/CodeSystem/bfarm/icd-10-gm',
    bindingId: 'http://fhir.de/ValueSet/bfarm/icd-10-gm',
    terms: { label: msg('Downloadbedingungen des BfArM'), url: `${BFARM}/DE/Kodiersysteme/Services/Downloads/hinweise_downloads.html` },
    manual: { url: DOWNLOADS, hint: 'ICD-10-GM … Systematik ClaML/XML (ZIP)' },
    listVersions: async () => (await client.offers()).map(({ url: _url, ...version }) => version),
    download: async (version) => {
      const content = readIcd10gm(await client.download(version));
      if (content.version !== version) throw new Error(t('Geliefert wurde die Version {version} statt {version2}.', { version: content.version, version2: version }));
      return content;
    },
    read: async (file) => readIcd10gm(file),
  };
}

export const plugin: FormBuilderPlugin = {
  manifest: {
    id: 'icd10gm',
    version: '1.0.0',
    apiVersion: '1.0',
    name: msg('ICD-10-GM-Import (BfArM)'),
    description: msg('Lädt die ICD-10-GM vom BfArM und spielt sie in den Terminologieserver ein. Zu finden unter „Terminologien“.'),
    extensionPoints: ['terminology'],
    permissions: ['network:request'],
  },
  activate(context) { context.registerTerminologySource(icd10gmSource()); },
};

export default plugin;

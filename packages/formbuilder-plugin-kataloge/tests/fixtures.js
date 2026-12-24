// Small files in the shape BfArM and loinc.org publish them. Codes and
// structure follow the real files; everything else is reduced.
const { deflateRawSync } = require('node:zlib');

function zip(files) {
  const parts = []; const directory = []; let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content); const data = deflateRawSync(raw); const title = Buffer.from(name);
    const head = (signature, size) => { const b = Buffer.alloc(size); b.writeUInt32LE(signature, 0); return b; };
    const local = head(0x04034b50, 30);
    local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(title.length, 26);
    const entry = head(0x02014b50, 46);
    entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(title.length, 28); entry.writeUInt32LE(offset, 42);
    parts.push(local, title, data); directory.push(entry, title); offset += 30 + title.length + data.length;
  }
  const list = Buffer.concat(directory); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(directory.length / 2, 8); end.writeUInt16LE(directory.length / 2, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, list, end]);
}

const label = (kind, text) => `<Rubric kind="${kind}"><Label xml:lang="de-DE" xml:space="default">${text}</Label></Rubric>`;
const cls = (code, kind, title, { up, down = [], extra = '', long } = {}) => `<Class code="${code}" kind="${kind}"><Meta name="ZusatzK" value="N"/>${up ? `<SuperClass code="${up}"/>` : ''}${down.map((c) => `<SubClass code="${c}"/>`).join('')}${extra}${label('preferred', title)}${long ? label('preferredLong', long) : ''}</Class>`;
const position = (list, code, title, { up, down = [] } = {}) => `<ModifierClass code="${code}" modifier="${list}"><SuperClass code="${up || list}"/>${down.map((c) => `<SubClass code="${c}"/>`).join('')}${label('preferred', title)}</ModifierClass>`;

function opsXml({ name = 'OPS', year = '2027', preliminary = 'false', more = '' } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ClaML version="2.0.0">
<Meta name="lang" value="de-DE"/><Meta name="preliminary" value="${preliminary}"/>
<Identifier authority="BfArM" uid="1.2.276.0.76.5.561"/>
<Title date="2026-10-16" name="${name}" version="${year}">Operationen- und Prozedurenschlüssel</Title>
<ClassKinds><ClassKind name="chapter"/><ClassKind name="block"/><ClassKind name="category"/></ClassKinds>
<Modifier code="ST5070"><SubClass code="0"/><SubClass code="1"/>${label('note', 'Der Zugang ist in der 6. Stelle zu kodieren:')}</Modifier>
${position('ST5070', '0', 'Offen chirurgisch lumbal')}
${position('ST5070', '1', 'Laparoskopisch')}
<Modifier code="ST538"><SubClass code=".0"/>${label('note', 'Lokalisation')}</Modifier>
${position('ST538', '.0', 'Arterien Kopf, extrakraniell, und Hals', { down: ['.00', '.01'] })}
${position('ST538', '.00', 'A. carotis n.n.bez.', { up: '.0' })}
${position('ST538', '.01', 'A. carotis communis mit Sinus caroticus', { up: '.0' })}
${cls('5', 'chapter', 'Operationen', { down: ['5-07...5-07'] })}
${cls('5-07...5-07', 'block', 'Operationen an endokrinen Drüsen', { up: '5', down: ['5-07'] })}
${cls('5-07', 'category', 'Operationen an anderen endokrinen Drüsen', { up: '5-07...5-07', down: ['5-071', '5-380'] })}
${cls('5-071', 'category', 'Partielle Adrenalektomie', { up: '5-07', down: ['5-071.0', '5-071.4'] })}
${cls('5-071.0', 'category', 'Exzision von erkranktem Gewebe', { up: '5-071', extra: '<ModifiedBy all="true" code="ST5070"/>' })}
${cls('5-071.4', 'category', 'Partielle Adrenalektomie', { up: '5-071', extra: '<ModifiedBy all="false" code="ST5070"><ValidModifierClass code="1"/></ModifiedBy>' })}
${cls('5-380', 'category', 'Inzision, Embolektomie und Thrombektomie von Blutgefäßen', { up: '5-07', extra: '<ModifiedBy all="false" code="ST538"><ValidModifierClass code=".0"/><ValidModifierClass code=".00"/></ModifiedBy>' })}
${cls('9-693', 'category', 'Einzelbetreuung', { down: ['9-693.1'] })}
${cls('9-693.1', 'category', 'Bei Kindern', { up: '9-693', down: ['9-693.15'] })}
${cls('9-693.15', 'category', 'Mehr als 18 Stunden pro Tag', { up: '9-693.1', long: 'Einzelbetreuung bei Kindern: Mehr als 18 Stunden pro Tag' })}
${more}
</ClaML>`;
}

const opsZip = (options) => zip({ 'ops2027syst_claml_liesmich.txt': 'Liesmich', 'Klassifikationsdateien/ops2027syst_claml_20261016.xml': opsXml(options) });

const ALPHA_LINES = [
  '1|I109254|||U61.2!|||200 bis 499 T-Helferzellen pro Mikroliter Blut bei HIV-Krankheit',
  '1|I97691|||B96.5!|||Acinetobacter als Erreger',
  '1|I125678|E75.2||||324|Morbus Fabry',
  '0|I1001|A00.0||||| Alte Cholera-Bezeichnung',
];
const alphaZip = ({ lines = ALPHA_LINES, name = 'icd10gm2026_alphaidse_edvtxt_20250926.txt' } = {}) => zip({
  'icd10gm2026_alphaidse_edvtxt_liesmich.txt': 'Liesmich', [name]: lines.join('\r\n') + '\r\n',
});

const LOINC_HEADER = '"LOINC_NUM","COMPONENT","PROPERTY","TIME_ASPCT","SYSTEM","SCALE_TYP","METHOD_TYP","CLASS","VersionLastChanged","CHNG_TYPE","DefinitionDescription","STATUS","CONSUMER_NAME","CLASSTYPE","FORMULA","EXMPL_ANSWERS","SURVEY_QUEST_TEXT","SURVEY_QUEST_SRC","UNITSREQUIRED","RELATEDNAMES2","SHORTNAME","ORDER_OBS","HL7_FIELD_SUBFIELD_ID","EXTERNAL_COPYRIGHT_NOTICE","EXAMPLE_UNITS","LONG_COMMON_NAME","EXAMPLE_UCUM_UNITS","STATUS_REASON","STATUS_TEXT","CHANGE_REASON_PUBLIC","COMMON_TEST_RANK","COMMON_ORDER_RANK","HL7_ATTACHMENT_STRUCTURE","EXTERNAL_COPYRIGHT_LINK","PanelType","AskAtOrderEntry","AssociatedObservations","VersionFirstReleased","ValidHL7AttachmentRequest","DisplayName"';
const loincRow = (code, name, status, version) => {
  const fields = Array(38).fill('');
  fields[0] = code; fields[1] = name.split(' ')[0]; fields[8] = version; fields[11] = status; fields[25] = name; fields[37] = '2.40';
  return fields.map((value) => `"${value.replace(/"/g, '""')}"`).join(',');
};
const loincZip = ({ german = true } = {}) => zip({
  'LoincTable/Loinc.csv': [LOINC_HEADER,
    loincRow('2345-7', 'Glucose [Mass/volume] in Serum or Plasma', 'ACTIVE', '2.81'),
    loincRow('718-7', 'Hemoglobin [Mass/volume] in Blood', 'ACTIVE', '2.77'),
    loincRow('1234-1', 'Old test, "quoted"\nwith a line break', 'DEPRECATED', '2.40'),
  ].join('\r\n') + '\r\n',
  ...(german ? { 'AccessoryFiles/LinguisticVariants/deDE15LinguisticVariant.csv': '"LOINC_NUM","COMPONENT","PROPERTY","TIME_ASPCT","SYSTEM","SCALE_TYP","METHOD_TYP","CLASS","SHORTNAME","LONG_COMMON_NAME","RELATEDNAMES2","LinguisticVariantDisplayName"\r\n"2345-7","Glucose","MCnc","Pkt","Ser/Plas","Qn","","CHEM","","","","Glukose [Masse/Volumen] in Serum oder Plasma"\r\n' } : {}),
});

module.exports = { zip, opsXml, opsZip, alphaZip, loincZip, ALPHA_LINES };

// Small files in the shape BfArM describes in its "ClaML-Kurzdokumentation".
// Codes and structure are theirs, everything else is reduced to what is needed.
const { deflateRawSync, crc32 } = require('node:zlib');

function zip(files, { store = false } = {}) {
  const parts = []; const directory = []; let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content); const data = store ? raw : deflateRawSync(raw); const title = Buffer.from(name);
    const head = (signature, size) => { const b = Buffer.alloc(size); b.writeUInt32LE(signature, 0); return b; };
    const local = head(0x04034b50, 30);
    local.writeUInt16LE(store ? 0 : 8, 8); local.writeUInt32LE(crc32 ? crc32(raw) : 0, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(title.length, 26);
    const entry = head(0x02014b50, 46);
    entry.writeUInt16LE(store ? 0 : 8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24); entry.writeUInt16LE(title.length, 28); entry.writeUInt32LE(offset, 42);
    parts.push(local, title, data); directory.push(entry, title); offset += 30 + title.length + data.length;
  }
  const list = Buffer.concat(directory); const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(directory.length / 2, 8); end.writeUInt16LE(directory.length / 2, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, list, end]);
}

const rubric = (kind, text) => `<Rubric kind="${kind}"><Label xml:lang="de" xml:space="default">${text}</Label></Rubric>`;
const cls = (code, kind, title, { up, down = [], extra = '', usage } = {}) => `<Class code="${code}" kind="${kind}"${usage ? ` usage="${usage}"` : ''}>
  <Meta name="Para295" value="V"/>${up ? `<SuperClass code="${up}"/>` : ''}${down.map((c) => `<SubClass code="${c}"/>`).join('')}${extra}${rubric('preferred', title)}</Class>`;
const list = (name, digits) => `<Modifier code="${name}">${Object.keys(digits).map((c) => `<SubClass code="${c}"/>`).join('')}${rubric('text', 'Die folgenden Stellen sind zu benutzen:')}</Modifier>
${Object.entries(digits).map(([code, [title, meta = '']]) => `<ModifierClass code="${code}" modifier="${name}">${meta}<SuperClass code="${name}"/>${rubric('preferred', title)}</ModifierClass>`).join('\n')}`;

function claml({ year = '2026', meta = '', usage = '<UsageKind mark="*" name="aster"/><UsageKind mark="†" name="dagger"/><UsageKind mark="!" name="optional"/>', more = '' } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE ClaML SYSTEM "ClaML.dtd">
<ClaML version="2.0.0">
<Meta name="lang" value="de"/>${meta}
<Identifier authority="BfArM" uid="1.2.3"/>
<Title date="2025-09-12" name="ICD-10" version="${year}"/>
<ClassKinds><ClassKind name="category"/><ClassKind name="block"/><ClassKind name="chapter"/></ClassKinds>
<UsageKinds>${usage}</UsageKinds>
<RubricKinds><RubricKind inherited="false" name="preferred"/><RubricKind inherited="false" name="preferredLong"/><RubricKind inherited="false" name="text"/></RubricKinds>
${list('S04E10_4', { '.0': ['Mit Koma'], '.2': ['Mit Nierenkomplikationen'] })}
${list('S04E10_5', { 0: ['Nicht als entgleist bezeichnet', '<Meta name="excludeOnPrecedingModifier" value="S04E10_4 .0"/>'], 1: ['Als entgleist bezeichnet'] })}
${list('S13M00_5', { 0: ['Mehrere Lokalisationen'], 4: ['Hand'], 5: ['Becken'] })}
${cls('IV', 'chapter', 'Endokrine Krankheiten', { down: ['E10-E14'] })}
${cls('E10-E14', 'block', 'Diabetes mellitus', { up: 'IV', down: ['E10'] })}
${cls('E10', 'category', 'Diabetes mellitus, Typ 1', { up: 'E10-E14', extra: '<ModifiedBy all="true" code="S04E10_4"/><ModifiedBy all="true" code="S04E10_5"/>' })}
${cls('XIII', 'chapter', 'Krankheiten des Muskel-Skelett-Systems', { down: ['M00-M25'], extra: '<ModifiedBy all="true" code="S13M00_5"/>' })}
${cls('M00-M25', 'block', 'Arthropathien', { up: 'XIII', down: ['M07', 'M23'] })}
${cls('M07', 'category', 'Arthritis psoriatica', { up: 'M00-M25', down: ['M07.0'] })}
${cls('M07.0', 'category', 'Distale Arthritis <Reference class="in brackets" code="L40.5">L40.5</Reference>', { up: 'M07', usage: 'aster', extra: '<ModifiedBy all="false" code="S13M00_5"><ValidModifierClass code="0"/><ValidModifierClass code="4"/></ModifiedBy>' })}
${cls('M23', 'category', 'Binnenschädigung des Kniegelenkes', { up: 'M00-M25', down: ['M23.5'], extra: '<ExcludeModifier code="S13M00_5"/>' })}
${cls('M23.5', 'category', 'Chronische Instabilität &amp; Schmerz', { up: 'M23' })}
${cls('XIX', 'chapter', 'Verletzungen', { down: ['S30-S39'] })}
${cls('S30-S39', 'block', 'Verletzungen der Lendenwirbelsäule', { up: 'XIX', down: ['S32'] })}
${cls('S32', 'category', 'Fraktur der Lendenwirbelsäule', { up: 'S30-S39', down: ['S32.0'] })}
${cls('S32.0', 'category', 'Fraktur eines Lendenwirbels', { up: 'S32', down: ['S32.01'] })}
<Class code="S32.01" kind="category"><SuperClass code="S32.0"/>${rubric('preferred', 'L1')}${rubric('preferredLong', 'Fraktur eines Lendenwirbels:\n    L1')}</Class>
${more}</ClaML>`;
}

const CODES = {
  'E10.01': 'Diabetes mellitus, Typ 1: Mit Koma: Als entgleist bezeichnet',
  'E10.20': 'Diabetes mellitus, Typ 1: Mit Nierenkomplikationen: Nicht als entgleist bezeichnet',
  'E10.21': 'Diabetes mellitus, Typ 1: Mit Nierenkomplikationen: Als entgleist bezeichnet',
  'M07.00': 'Distale Arthritis L40.5: Mehrere Lokalisationen',
  'M07.04': 'Distale Arthritis L40.5: Hand',
  'M23.5': 'Chronische Instabilität & Schmerz',
  'S32.01': 'Fraktur eines Lendenwirbels: L1',
};

const XSD = `<?xml version="1.0" encoding="UTF-8"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
<xs:import namespace="http://www.w3.org/XML/1998/namespace"/>
<xs:element name="ClaML"><xs:complexType><xs:sequence>${['Meta', 'Identifier', 'Title', 'ClassKinds', 'UsageKinds', 'RubricKinds', 'Modifier', 'ModifierClass', 'Class'].map((n) => `<xs:element ref="${n}" minOccurs="0" maxOccurs="unbounded"/>`).join('')}</xs:sequence><xs:attribute name="version" use="required"/></xs:complexType></xs:element>
<xs:complexType name="named"><xs:attribute name="name" use="required"/></xs:complexType>
<xs:element name="Meta"><xs:complexType><xs:complexContent><xs:extension base="named"><xs:attribute name="value" use="required"/></xs:extension></xs:complexContent></xs:complexType></xs:element>
<xs:element name="Identifier"><xs:complexType><xs:attribute name="authority"/><xs:attribute name="uid" use="required"/></xs:complexType></xs:element>
<xs:element name="Title"><xs:complexType mixed="true"><xs:attribute name="name" use="required"/><xs:attribute name="date"/><xs:attribute name="version"/></xs:complexType></xs:element>
<xs:element name="ClassKinds"><xs:complexType><xs:sequence><xs:element name="ClassKind" type="named" maxOccurs="unbounded"/></xs:sequence></xs:complexType></xs:element>
<xs:element name="UsageKinds"><xs:complexType><xs:sequence><xs:element ref="UsageKind" maxOccurs="unbounded"/></xs:sequence></xs:complexType></xs:element>
<xs:element name="UsageKind"><xs:complexType><xs:attribute name="name"/><xs:attribute name="mark"/></xs:complexType></xs:element>
<xs:element name="RubricKinds"><xs:complexType><xs:sequence><xs:element ref="RubricKind" maxOccurs="unbounded"/></xs:sequence></xs:complexType></xs:element>
<xs:element name="RubricKind"><xs:complexType><xs:attribute name="name"/><xs:attribute name="inherited"/></xs:complexType></xs:element>
<xs:element name="Modifier"><xs:complexType><xs:sequence><xs:element ref="SubClass"/><xs:element ref="Rubric"/></xs:sequence><xs:attribute name="code" use="required"/></xs:complexType></xs:element>
<xs:element name="ModifierClass"><xs:complexType><xs:sequence><xs:element ref="Meta"/><xs:element ref="SuperClass"/><xs:element ref="Rubric"/></xs:sequence><xs:attribute name="code" use="required"/><xs:attribute name="modifier" use="required"/></xs:complexType></xs:element>
<xs:element name="Class"><xs:complexType><xs:sequence>${['Meta', 'SuperClass', 'SubClass', 'ModifiedBy', 'ExcludeModifier', 'Rubric'].map((n) => `<xs:element ref="${n}"/>`).join('')}</xs:sequence><xs:attribute name="code" use="required"/><xs:attribute name="kind" use="required"/><xs:attribute name="usage"/></xs:complexType></xs:element>
${['SuperClass', 'SubClass', 'ExcludeModifier', 'ValidModifierClass'].map((n) => `<xs:element name="${n}"><xs:complexType><xs:attribute name="code" type="xs:NMTOKEN" use="required"/></xs:complexType></xs:element>`).join('\n')}
<xs:element name="ModifiedBy"><xs:complexType><xs:sequence><xs:element ref="ValidModifierClass"/></xs:sequence><xs:attribute name="code" use="required"/><xs:attribute name="all"/></xs:complexType></xs:element>
<xs:element name="Rubric"><xs:complexType><xs:sequence><xs:element ref="Label"/></xs:sequence><xs:attribute name="kind" use="required"/><xs:attribute name="id"/></xs:complexType></xs:element>
<xs:element name="Label"><xs:complexType mixed="true"><xs:choice><xs:element ref="Reference"/></xs:choice><xs:attribute ref="xml:lang" use="required"/><xs:attribute ref="xml:space"/></xs:complexType></xs:element>
<xs:element name="Reference"><xs:complexType mixed="true"><xs:attribute name="class"/><xs:attribute name="code"/></xs:complexType></xs:element>
</xs:schema>`;

const DTD = `<!-- <!ELEMENT Alt EMPTY> -->
<!ENTITY % code "code NMTOKEN #REQUIRED">
<!ELEMENT ClaML (Meta*, Identifier*, Title, ClassKinds, UsageKinds?, RubricKinds, Modifier*, ModifierClass*, Class*)>
<!ATTLIST ClaML version CDATA #REQUIRED>
<!ELEMENT Meta EMPTY> <!ATTLIST Meta name CDATA #REQUIRED value CDATA #REQUIRED>
<!ELEMENT Identifier EMPTY> <!ATTLIST Identifier authority CDATA #IMPLIED uid CDATA #REQUIRED>
<!ELEMENT Title (#PCDATA)> <!ATTLIST Title name CDATA #REQUIRED version CDATA #IMPLIED date CDATA #IMPLIED>
<!ELEMENT ClassKinds (ClassKind+)> <!ELEMENT ClassKind EMPTY> <!ATTLIST ClassKind name NMTOKEN #REQUIRED>
<!ELEMENT UsageKinds (UsageKind+)> <!ELEMENT UsageKind EMPTY> <!ATTLIST UsageKind name NMTOKEN #REQUIRED mark CDATA #REQUIRED>
<!ELEMENT RubricKinds (RubricKind+)> <!ELEMENT RubricKind EMPTY> <!ATTLIST RubricKind name NMTOKEN #REQUIRED inherited (true|false) "true">
<!ELEMENT Modifier (SubClass*, Rubric*)> <!ATTLIST Modifier %code;>
<!ELEMENT ModifierClass (Meta*, SuperClass, SubClass*, Rubric*)> <!ATTLIST ModifierClass modifier NMTOKEN #REQUIRED %code;>
<!ELEMENT Class (Meta*, SuperClass*, SubClass*, ModifiedBy*, ExcludeModifier*, Rubric*)>
<!ATTLIST Class kind NMTOKEN #REQUIRED %code; usage NMTOKEN #IMPLIED>
<!ELEMENT SuperClass EMPTY> <!ATTLIST SuperClass %code;> <!ELEMENT SubClass EMPTY> <!ATTLIST SubClass %code;>
<!ELEMENT ExcludeModifier EMPTY> <!ATTLIST ExcludeModifier %code;> <!ELEMENT ValidModifierClass EMPTY> <!ATTLIST ValidModifierClass %code;>
<!ELEMENT ModifiedBy (Meta*, ValidModifierClass*)> <!ATTLIST ModifiedBy %code; all (true|false) "true">
<!ELEMENT Rubric (Label+)> <!ATTLIST Rubric kind NMTOKEN #REQUIRED id ID #IMPLIED>
<!ELEMENT Label (#PCDATA | Reference)*> <!ATTLIST Label xml:lang NMTOKEN #REQUIRED xml:space (default|preserve) "default">
<!ELEMENT Reference (#PCDATA)> <!ATTLIST Reference class CDATA #IMPLIED code CDATA #IMPLIED>`;

module.exports = { zip, claml, cls, rubric, CODES, XSD, DTD };

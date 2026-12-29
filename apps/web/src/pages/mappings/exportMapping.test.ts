import { expect, it } from 'vitest';
import type { MappingTemplateDetail } from 'core';
import { mappingCsv, mappingWishes } from './exportMapping';
import { describeFields } from './flowModel';
import { jsonLines, valuesAt } from './jsonLines';

const detail: MappingTemplateDetail = {
  system: { name: 'Demo' }, templateId: 'test_Diagnosis.v1.2.0', resourceType: 'Condition', mappings: [],
  fields: [
    { flatPath: 'd/side', label: 'Seite', rmType: 'DV_CODED_TEXT', section: ['Diagnose', 'Ort'], repeatable: false },
    { flatPath: 'd/severity', label: '=Schweregrad; "wie schlimm"', rmType: 'DV_CODED_TEXT', section: ['Diagnose'], variant: 'Auswahl', repeatable: false },
    { flatPath: 'd/name', label: 'Name', rmType: 'DV_TEXT', section: ['Diagnose'], repeatable: false },
  ],
  // The published form and its draft are listed as one.
  forms: [{ id: 'f', lineageId: 'f', name: 'Aufnahme', version: '1.0.0', status: 'published', fields: ['d/severity'] }, { id: 'g', lineageId: 'f', name: 'Aufnahme', version: '1.1.0', status: 'draft', fields: ['d/severity'] }],
  plan: [
    { flatPath: 'd/severity', resourceType: 'Condition', targetPath: 'severity', note: 'Nur leicht | mittel\nund schwer', updatedAt: '' },
    { flatPath: 'd/name', resourceType: 'Condition', targetPath: 'code', updatedAt: '' },
  ],
  run: {
    id: 'r', templateId: 'test_Diagnosis.v1.2.0', resourceType: 'Condition', mappingVersion: '1.0', status: 'finished', step: 'done', progress: {}, remaining: 0, startedAt: '2026-05-04T10:00:00Z', unexplained: [], outdated: false,
    results: [
      { flatPath: 'd/side', outcome: 'arrives', targets: [{ path: 'bodySite.coding(sct).code', translations: [{ code: 'l', text: 'links', values: ['7771000'] }, { code: 'r', text: 'rechts', values: [] }] }] },
      { flatPath: 'd/severity', outcome: 'lost', targets: [] }, { flatPath: 'd/name', outcome: 'arrives', targets: [{ path: 'code.text' }] },
    ],
  },
};
const fields = describeFields(detail);

it('writes a table that German Excel opens as it is meant', () => {
  const rows = mappingCsv(detail, fields).split('\r\n');
  expect(rows[0]).toBe('\uFEFFGruppe;Feld;Datentyp;Formulare;Ergebnis;FHIR-Ziel;FHIR-Ziel in Worten;Übersetzung;Geplantes Ziel;Stand der Planung;Hinweis;openEHR-Pfad');
  expect(rows[1]).toBe('Diagnose › Ort;Seite;Auswahl;;kommt an;Condition.bodySite.coding(sct).code;Körperstelle · Code (SNOMED CT);"links → 7771000\nrechts → nichts";;;;d/side');
  // Quotes are doubled, and a label that starts like a formula stays text.
  expect(rows[2]).toContain('"\'=Schweregrad; ""wie schlimm"" (Auswahl)";Auswahl;Aufnahme;geht verloren;;;;Condition.severity;noch offen;');
});

it('lists as wishes only what is not built yet', () => {
  const text = mappingWishes(detail, fields);
  expect(text).toContain('# Mapping-Wünsche: Diagnose nach FHIR Condition');
  expect(text).toContain('| `severity` (Schweregrad) | geht verloren | Nur leicht \\| mittel und schwer | `d/severity` |');
  expect(text).not.toContain('`d/name`');
  expect(mappingWishes({ ...detail, resourceType: null, run: undefined }, describeFields({ ...detail, resourceType: null, run: undefined }))).toContain('keines, es muss neu angelegt werden');
});

it('prints JSON line by line and finds the values of a target', () => {
  const resource = { code: { coding: [{ system: 'http://snomed.info/sct', code: '12' }] }, tags: [], active: true };
  expect(jsonLines(resource).map(({ depth, key, text }) => `${' '.repeat(depth)}${key ? `${key}: ` : ''}${text}`)).toEqual([
    '{', ' code: {', '  coding: [', '   {', '    system: "http://snomed.info/sct",', '    code: "12"', '   }', '  ]', ' },', ' tags: [],', ' active: true', '}',
  ]);
  const [found] = valuesAt(resource, new Set(['code.coding(sct).code']));
  expect(found).toEqual({ pointer: '/code/coding/0/code', value: '12' });
  expect(jsonLines(resource).find(({ pointer }) => pointer === found.pointer)).toMatchObject({ key: 'code', text: '"12"' });
});

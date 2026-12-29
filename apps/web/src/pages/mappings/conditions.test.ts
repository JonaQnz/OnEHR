import { expect, it } from 'vitest';
import type { ConnectionMapping } from 'core';
import { namedPlaces, readConditions } from './conditions';

const mapping = (source: ConnectionMapping['source'], conditions: Record<string, string[]>): ConnectionMapping => ({
  id: 'm', name: 'm', active: true, source, target: { protocol: 'openEHR', type: 'Composition' }, conditions: Object.entries(conditions).map(([path, values]) => ({ path, values })),
});
const component = (code: string, below: string): string => `component[isList: true, where: 'code.coding[isList: true].code="${code}"'].${below}`;

// Notation and order as a mapping service lists them.
const PRESSURE = mapping({ protocol: 'FHIR', type: 'Observation' }, {
  [component('8480-6', 'valueQuantity.value')]: [], 'identifier[isList: true].value': [], 'encounter.reference': [],
  [component('8480-6', 'code.coding[isList: true].system')]: ['http://loinc.org'], [component('8480-6', 'code.coding[isList: true].code')]: ['8480-6'],
  'code.coding[isList: true].system': ['http://loinc.org'], 'code.coding[isList: true].code': ['85354-9'],
  resourceType: ['Observation'], 'identifier[isList: true].system': [], effectiveDateTime: [],
});
/** Two of these belong to other conversions, so they can hardly be required. The list does not say. */
const LAB = mapping({ protocol: 'FHIR', type: 'Observation' }, {
  [`code.coding[isList: true, where: "code='33732-9'"].code`]: [], 'code.coding[isList: true].code': [], 'category[isList: true].coding[isList: true].code': ['26436-6', 'LAB'],
  [`meta[where: 'profile[isList: true]="https://example.org/StructureDefinition/tumor"'].profile[isList: true]`]: [],
});
const MESSAGE = mapping({ protocol: 'HL7v2', type: 'OBX' }, { 'OBX.5.1': [], 'OBX.3.1': ['8480-6', 'SYS'], '.[concat: "OBX.14.1, OBR.7.1"]': [], 'MSH.9.1': ['ORU'] });

it('says in words by what a conversion recognises its data', () => {
  expect(readConditions(PRESSURE)).toEqual({
    recognised: [{ label: 'Was gemessen wurde', values: ['85354-9'], system: 'LOINC' }, { label: 'Teilwert · systolisch', values: ['8480-6'], system: 'LOINC' }],
    others: ['Zeitpunkt der Messung', 'Kennung', 'Aufenthalt'],
  });
  expect(readConditions(LAB)).toEqual({
    recognised: [{ label: 'Kategorie', values: ['26436-6', 'LAB'] }],
    others: ['Was gemessen wurde', 'Was gemessen wurde (33732-9)', 'Metadaten · tumor · Profil'],
  });
});

it('keeps the names of HL7v2 fields', () => {
  expect(readConditions(MESSAGE)).toEqual({
    recognised: [{ label: 'MSH.9.1', values: ['ORU'] }, { label: 'OBX.3.1', values: ['8480-6', 'SYS'] }],
    others: ['OBX.5.1', 'OBX.14.1 + OBR.7.1'],
  });
});

it('names every place of the resource once, and only those a field could lead to', () => {
  expect(namedPlaces(PRESSURE).map(({ path, label }) => [path, label])).toEqual([
    ['code.coding', 'Was gemessen wurde'], ['effectiveDateTime', 'Zeitpunkt der Messung'], ['component(8480-6).valueQuantity', 'Teilwert · systolisch'], ['identifier', 'Kennung'],
  ]);
  expect(namedPlaces(LAB).map(({ path }) => path)).toEqual(['code.coding', 'category.coding']);
  expect(namedPlaces(MESSAGE)).toEqual([]);
  expect(namedPlaces(undefined)).toEqual([]);
});

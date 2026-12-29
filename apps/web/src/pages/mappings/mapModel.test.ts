import { describe, expect, it } from 'vitest';
import type { ConnectionMapping, MappingOverview, MappingOverviewTemplate } from 'core';
import { bandPath, buildMap, connected, layoutMap } from './mapModel';
import { spread } from './spread';

const mapping = (id: string, source: [string, string], templateId?: string, extra: Partial<ConnectionMapping> = {}): ConnectionMapping => ({
  id, name: id, active: true, source: { protocol: source[0], type: source[1] },
  target: templateId ? { protocol: 'openEHR', type: 'Composition' } : { protocol: 'FHIR', type: 'Coverage' }, ...(templateId ? { templateId } : {}), conditions: [], ...extra,
});
const template = (templateId: string, resourceType: string | null, extra: Partial<MappingOverviewTemplate> = {}): MappingOverviewTemplate =>
  ({ templateId, resourceType, forms: [], planned: 0, ...extra });
const run = (arrives: number, outdated = false) => ({ id: 'run', startedAt: '2026-01-01T00:00:00Z', counts: { arrives, lost: 3, unclear: 0, untested: 0 }, outdated });
const form = (id: string, fields: number, arrives: number, status = 'published') => ({ id, lineageId: id, name: `Formular ${id}`, version: '1.0.0', status, fields, arrives });

const overview: MappingOverview = {
  system: { name: 'Demo', purpose: 'test' },
  mappings: [
    mapping('bp', ['FHIR', 'Observation'], 'test_BloodPressure.v1.1.0', { conditions: [{ path: "component[isList: true, where: 'code.coding.code=\"8480-6\"'].valueQuantity.value", values: [] }] }),
    mapping('hr', ['FHIR', 'Observation'], 'test_HeartRate.v1.1.0'),
    mapping('dg', ['FHIR', 'Condition'], 'test_Diagnosis.v1.2.0'),
    mapping('obx-bp', ['HL7v2', 'OBX'], 'test_BloodPressure.v1.1.0'),
    mapping('obx-hr', ['HL7v2', 'OBX'], 'test_HeartRate.v1.1.0'),
    mapping('in1', ['HL7v2', 'IN1']),
  ],
  templates: [
    template('onehr_schlaf.v1', null, { forms: [form('schlaf', 8, 0, 'draft')] }),
    template('test_BloodPressure.v1.1.0', 'Observation', { run: run(10), forms: [form('rr', 8, 3), form('vital', 4, 4)] }),
    template('test_Diagnosis.v1.2.0', 'Condition'),
    template('test_HeartRate.v1.1.0', 'Observation', { run: run(5, true), forms: [form('vital', 2, 2)] }),
  ],
};
const ids = (model: ReturnType<typeof buildMap>) => model.groups.flatMap(({ templates }) => templates.map(({ templateId }) => templateId));

describe('buildMap', () => {
  it('groups templates by FHIR resource, the ones without a target last', () => {
    const model = buildMap(overview);
    expect(model.groups.map(({ resourceType, title, templates }) => [resourceType, title, templates.map(({ title: name }) => name)])).toEqual([
      ['Observation', 'Messwert oder Beobachtung', ['Blutdruck', 'Herzfrequenz']], ['Condition', 'Diagnose', ['Diagnose']], [null, 'Kein Ziel in FHIR', ['Schlaf']],
    ]);
    expect(model.others.map(({ id }) => id)).toEqual(['in1']);
  });

  it('adds up what arrives of a form over all its templates', () => {
    const { sources } = buildMap(overview);
    expect(sources.find(({ id }) => id === 'form:vital')).toMatchObject({ templateIds: ['test_BloodPressure.v1.1.0', 'test_HeartRate.v1.1.0'], arrives: { count: 6, of: 6 } });
    expect(sources.find(({ id }) => id === 'form:schlaf')).toMatchObject({ draft: true, templateIds: ['onehr_schlaf.v1'] });
    expect(sources.find(({ id }) => id === 'form:schlaf')).not.toHaveProperty('hasTarget');
    expect(sources.find(({ kind }) => kind === 'message')).toMatchObject({ title: 'OBX', detail: 'Messwert', templateIds: ['test_BloodPressure.v1.1.0', 'test_HeartRate.v1.1.0'] });
  });

  it('filters by what needs attention, with counts that do not depend on the search', () => {
    expect(buildMap(overview).counts).toEqual({ all: 4, forms: 3, losses: 1, unchecked: 2, 'no-target': 1 });
    expect(ids(buildMap(overview, { filter: 'losses' }))).toEqual(['test_BloodPressure.v1.1.0']);
    expect(ids(buildMap(overview, { filter: 'unchecked' }))).toEqual(['test_HeartRate.v1.1.0', 'test_Diagnosis.v1.2.0']);
    // Master data cannot be tested, so nothing is missing there.
    const person = { mappings: [mapping('p', ['FHIR', 'Patient'], 'test_Person.v1.1.1', { target: { protocol: 'openEHR', type: 'persistentComposition' } })], templates: [template('test_Person.v1.1.1', 'Patient')] };
    expect(buildMap({ ...overview, ...person }).counts).toMatchObject({ all: 1, unchecked: 0 });
    expect(buildMap(overview, { query: 'gibtsnicht' })).toMatchObject({ groups: [], sources: [], counts: { all: 4 } });
  });

  it('finds templates by other words, forms, segments and codes, and says why', () => {
    const found = (query: string) => buildMap(overview, { query }).groups.flatMap(({ templates }) => templates.map(({ title, foundBy }) => [title, foundBy]));
    expect(found('puls')).toEqual([['Herzfrequenz', undefined]]);
    expect(found('condition')).toEqual([['Diagnose', undefined]]);
    expect(found('8480-6')).toEqual([['Blutdruck', 'Bedingung component(8480-6).valueQuantity.value']]);
    expect(found('formular rr')).toEqual([['Blutdruck', 'Formular „Formular rr“']]);
    expect(found('obx herz')).toEqual([['Herzfrequenz', 'HL7v2 OBX']]);
  });
});

describe('layoutMap', () => {
  const model = buildMap(overview);
  const layout = layoutMap(model);

  it('keeps every lane free of overlaps', () => {
    for (const lane of [layout.templates, layout.sources, layout.resources]) {
      const boxes = [...lane.values()].sort((a, b) => a.y - b.y);
      boxes.slice(1).forEach((box, index) => expect(box.y).toBeGreaterThanOrEqual(boxes[index].y + boxes[index].height));
      boxes.forEach((box) => expect(box.y + box.height).toBeLessThanOrEqual(layout.height));
    }
  });

  it('draws one band per connection and none to a missing target', () => {
    expect(layout.bands.map(({ id }) => id).sort()).toEqual([
      'form:rr>test_BloodPressure.v1.1.0', 'form:schlaf>onehr_schlaf.v1', 'form:vital>test_BloodPressure.v1.1.0', 'form:vital>test_HeartRate.v1.1.0',
      'message:OBX>test_BloodPressure.v1.1.0', 'message:OBX>test_HeartRate.v1.1.0',
      'test_BloodPressure.v1.1.0>Observation', 'test_Diagnosis.v1.2.0>Condition', 'test_HeartRate.v1.1.0>Observation',
    ]);
    expect(bandPath({ left: [0, 10], right: [20, 30] })).toBe('M0 0C50 0 50 20 100 20V30C50 30 50 10 0 10Z');
  });

  it('follows a connection in both directions without wandering to the neighbours', () => {
    expect([...connected('form:rr', layout.bands)].filter((id) => !id.includes('>'))).toEqual(['form:rr', 'test_BloodPressure.v1.1.0', 'Observation']);
    expect([...connected('Condition', layout.bands)]).toEqual(['Condition', 'test_Diagnosis.v1.2.0>Condition', 'test_Diagnosis.v1.2.0']);
  });
});

describe('spread', () => {
  it('leaves boxes alone that have room, and shares the shift between those that do not', () => {
    expect(spread([{ top: 0, height: 10 }, { top: 50, height: 10 }], 5)).toEqual([0, 50]);
    expect(spread([{ top: 100, height: 10 }, { top: 100, height: 10 }], 5)).toEqual([92.5, 107.5]);
    expect(spread([{ top: -20, height: 10 }, { top: 0, height: 10 }], 5)).toEqual([0, 15]);
  });
});

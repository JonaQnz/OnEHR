import { describe, expect, it } from 'vitest';
import type { MappingField, MappingFieldResult, MappingTemplateDetail } from 'core';
import { describeFields, emptyElements, layoutFlow, linkPath, opennessOf, proposeTargets, visibleFields } from './flowModel';

const field = (flatPath: string, section: string[], extra: Partial<MappingField> = {}): MappingField => ({ flatPath, label: flatPath.split('/').pop()!, rmType: 'DV_TEXT', section, repeatable: false, ...extra });
const arrives = (flatPath: string, ...paths: string[]): MappingFieldResult => ({ flatPath, outcome: 'arrives', targets: paths.map((path) => ({ path })) });
const lost = (flatPath: string): MappingFieldResult => ({ flatPath, outcome: 'lost', targets: [] });
const run = (results: MappingFieldResult[]) => ({ id: 'r', templateId: 't', resourceType: 'Condition', status: 'finished' as const, step: 'done', progress: {}, remaining: 0, startedAt: '2026-01-01T00:00:00Z', unexplained: [], results });

const detail: MappingTemplateDetail = {
  system: { name: 'Demo' }, templateId: 't', resourceType: 'Condition', mappings: [],
  fields: [
    field('t/d/name', ['Diagnose']), field('t/d/side', ['Diagnose'], { rmType: 'DV_CODED_TEXT', label: 'Seite' }),
    field('t/d/severity', ['Diagnose'], { rmType: 'DV_CODED_TEXT', label: 'Schweregrad' }), field('t/d/cause', ['Diagnose']), field('t/d/course', ['Diagnose']), field('t/d/more', ['Diagnose']),
    field('t/d/x/period', ['Diagnose', 'Verlauf'], { rmType: 'DV_INTERVAL<DV_DATE_TIME>', label: 'Dauer', variant: 'Zeitraum' }),
    field('t/d/x/period/lower', ['Diagnose', 'Verlauf'], { rmType: 'DV_DATE_TIME', label: 'Beginn' }), field('t/d/x/period/upper', ['Diagnose', 'Verlauf'], { rmType: 'DV_DATE_TIME', label: 'Ende' }),
  ],
  forms: [{ id: 'f', lineageId: 'f', name: 'Aufnahme', version: '1.0.0', status: 'published', fields: ['t/d/name', 't/d/severity', 't/d/x/period'] }],
  plan: [
    { flatPath: 't/d/side', resourceType: 'Condition', targetPath: 'bodySite', updatedAt: '' }, { flatPath: 't/d/name', resourceType: 'Condition', targetPath: 'code', updatedAt: '' },
    { flatPath: 't/d/cause', resourceType: 'Condition', targetPath: 'evidence.code', updatedAt: '' },
  ],
  run: { ...run([
    arrives('t/d/name', 'code.text'), arrives('t/d/side', 'code.coding(icd-10-gm).code', 'code.coding(icd-10-gm).display'), lost('t/d/severity'), lost('t/d/cause'), lost('t/d/course'), lost('t/d/more'),
    arrives('t/d/x/period/lower', 'onsetDateTime'), lost('t/d/x/period/upper'), arrives('t/d/x/period', 'onsetDateTime'),
  ]), outdated: false },
  previous: { id: 'p', startedAt: '', results: [lost('t/d/name'), arrives('t/d/severity', 'severity.text'), lost('t/d/cause')] },
};
const fields = describeFields(detail);
const get = (flatPath: string) => fields.find((candidate) => candidate.flatPath === flatPath)!;

describe('describeFields', () => {
  it('lists an interval by its beginning and end, under the name of the interval', () => {
    expect(fields.map(({ flatPath }) => flatPath)).not.toContain('t/d/x/period');
    expect(get('t/d/x/period/lower')).toMatchObject({ label: 'Dauer', variant: 'Zeitraum · Beginn', outcome: 'arrives', places: ['onsetDateTime'] });
    // The form shows the interval as a whole.
    expect(get('t/d/x/period/upper').forms.map(({ name }) => name)).toEqual(['Aufnahme']);
  });

  it('takes code and text of one coding as one place', () => {
    expect(get('t/d/side').places).toEqual(['code.coding(icd-10-gm)']);
  });

  it('compares the plan with the result, and the result with the run before', () => {
    expect(fields.flatMap(({ flatPath, plan }) => (plan ? [[flatPath, plan.state]] : []))).toEqual([['t/d/name', 'done'], ['t/d/side', 'differs'], ['t/d/cause', 'open']]);
    expect(fields.flatMap(({ flatPath, change }) => (change ? [[flatPath, change]] : []))).toEqual([['t/d/name', 'new'], ['t/d/severity', 'gone']]);
  });
});

describe('layoutFlow', () => {
  const titles = (layout: ReturnType<typeof layoutFlow>) => layout.rows.map((row) => (row.kind === 'group' ? `# ${row.title} ${row.arrives}/${row.total}` : row.kind === 'rest' ? `+${row.count}` : row.field.flatPath));

  it('shows what matters and folds the rest', () => {
    const many = describeFields({ ...detail, fields: [...detail.fields, field('t/d/even_more', ['Diagnose'])] });
    expect(titles(layoutFlow(many, 'Condition'))).toEqual([
      '# Diagnose 2/7', 't/d/name', 't/d/side', 't/d/severity', 't/d/cause', '+3', '# Verlauf 1/2', 't/d/x/period/lower', 't/d/x/period/upper',
    ]);
    expect(titles(layoutFlow(many, 'Condition', { open: { Diagnose: 'full', 'Diagnose › Verlauf': 'closed' } }))).toEqual([
      '# Diagnose 2/7', 't/d/name', 't/d/side', 't/d/severity', 't/d/cause', 't/d/course', 't/d/more', 't/d/even_more', '# Verlauf 1/2',
    ]);
  });

  it('names the heading above a group only where it does not stand right before it', () => {
    const groups = (...sections: string[][]) => layoutFlow(describeFields({ ...detail, run: undefined, forms: [], plan: [], fields: sections.map((section, index) => field(`t/${index}`, section)) }), null)
      .rows.flatMap((row) => (row.kind === 'group' ? [[row.title, row.above, row.nested, row.tested]] : []));
    expect(groups(['A'], ['A', 'B'], ['A', 'C'], ['D', 'E'], ['A', 'B', 'F'])).toEqual([
      ['A', undefined, false, false], ['B', undefined, true, false], ['C', undefined, true, false], ['E', 'D', false, false], ['F', 'A › B', false, false],
    ]);
  });

  it('draws arriving, planned and proposed lines; those of a closed group start at its heading', () => {
    const proposals = proposeTargets(fields, fields, 'Condition');
    expect([...proposals].map(([path, element]) => [path, element.path])).toContainEqual(['t/d/severity', 'severity']);
    const layout = layoutFlow(fields, 'Condition', { proposals, open: { 'Diagnose › Verlauf': 'closed' } });
    expect(layout.links.map(({ row, place, kind }) => [row, place, kind])).toEqual(expect.arrayContaining([
      ['t/d/name', 'code.text', 'arrives'], ['t/d/side', 'code.coding(icd-10-gm)', 'arrives'], ['t/d/side', '+bodySite', 'planned'],
      ['t/d/cause', '+evidence.code', 'planned'], ['t/d/severity', '+severity', 'proposed'], ['Diagnose › Verlauf', 'onsetDateTime', 'arrives'],
    ]));
    // Built as planned, so there is nothing left to draw as a plan.
    expect(layout.links.filter(({ row, kind }) => row === 't/d/name' && kind === 'planned')).toEqual([]);
    expect(layout.places.map(({ id, state }) => [id, state])).toEqual(expect.arrayContaining([['code.text', 'real'], ['+bodySite', 'planned'], ['+severity', 'proposed']]));
    expect(layout.places.find(({ id }) => id === '+severity')).toMatchObject({ label: 'Schweregrad', state: 'proposed' });
  });

  it('keeps places apart and lines inside their place', () => {
    const { places, links, height } = layoutFlow(fields, 'Condition');
    places.slice(1).forEach((place, index) => expect(place.y).toBeGreaterThanOrEqual(places[index].y + places[index].height));
    for (const link of links) {
      const place = places.find(({ id }) => id === link.place)!;
      expect(link.to).toBeGreaterThan(place.y);
      expect(link.to).toBeLessThan(place.y + place.height);
    }
    expect(height).toBeGreaterThanOrEqual(places[places.length - 1].y + places[places.length - 1].height);
    expect(linkPath(10, 20)).toBe('M0 10C50 10 50 20 100 20');
  });

  it('narrows to a form, a state or a search, also by the name of the target', () => {
    const paths = (view: Parameters<typeof visibleFields>[1]) => visibleFields(fields, view, 'Condition').map(({ flatPath }) => flatPath);
    expect(paths({ formId: 'f' })).toEqual(['t/d/name', 't/d/severity', 't/d/x/period/lower', 't/d/x/period/upper']);
    expect(paths({ formId: 'f', show: 'lost' })).toEqual(['t/d/severity', 't/d/x/period/upper']);
    expect(paths({ query: 'körperstelle' })).toEqual(['t/d/side']);
    expect(paths({ query: 'verlauf ende' })).toEqual(['t/d/x/period/upper']);
  });

  it('keeps the groups as they were while values are being changed', () => {
    const many = describeFields({ ...detail, fields: [...detail.fields, field('t/d/even_more', ['Diagnose']), field('t/d/most', ['Diagnose'])] });
    const rows = (view: Parameters<typeof layoutFlow>[2]) => layoutFlow(many, 'Condition', view).rows.flatMap((row) => (row.kind === 'field' ? [row.field.flatPath] : []));
    const steady = opennessOf(layoutFlow(many, 'Condition'));
    expect(steady).toEqual({ Diagnose: 'short', 'Diagnose › Verlauf': 'full' });
    expect(rows({ steady })).not.toContain('t/d/course');
    expect(rows({ steady, edited: new Set(['t/d/course']) }), 'a field somebody changed stays in sight').toEqual(expect.arrayContaining(['t/d/course', 't/d/name']));
    expect(rows({ steady: { Diagnose: 'closed' } })).not.toContain('t/d/name');
    expect(rows({ steady: { Diagnose: 'closed' }, open: { Diagnose: 'full' } }), 'who opens a group has the last word').toContain('t/d/name');
  });

  it('writes the values from FHIR on their places and marks what is new', () => {
    const resource = { resourceType: 'Condition', code: { text: 'Asthma' }, onsetDateTime: '2026-01-02' };
    const { places } = layoutFlow(fields, 'Condition', { resource, changed: new Set(['code.text']) });
    const named = Object.fromEntries(places.map(({ path, values, fresh }) => [path, [values, Boolean(fresh)]]));
    expect(named['code.text']).toEqual([['Asthma'], true]);
    expect(named.onsetDateTime).toEqual([['2026-01-02'], false]);
  });

  it('shows a small template whole while nothing is known about it', () => {
    const untested = describeFields({ ...detail, run: undefined, previous: undefined, plan: [], forms: [] });
    expect(layoutFlow(untested, 'Condition').rows.filter(({ kind }) => kind === 'field')).toHaveLength(untested.length);
    expect(layoutFlow(untested, null)).toMatchObject({ places: [], links: [] });
  });
});

it('names the empty elements, required ones first', () => {
  const empty = emptyElements(describeFields({ ...detail, run: undefined }), 'Condition').map(({ path }) => path);
  expect(empty[0]).toBe('code');
  expect(emptyElements(fields, 'Condition').map(({ path }) => path)).not.toContain('onsetDateTime');
});

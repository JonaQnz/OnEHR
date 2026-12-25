import { expect, it } from 'vitest';
import { canonicalToFormBuilder, formBuilderToCanonical } from './formBuilderAdapter';
import { templateDrag } from '../pages/FormBuilder';

// A form that is opened and saved in the builder must keep the rule that a
// field is mandatory only within an optional part of its template.
const drug = { type: 'input-text', id: 'drug', name: 'drug', label: 'Arzneimittel', requiredWithin: '/order', binding: { templateAlias: 't', path: '/order/activity/drug', rmType: 'DV_TEXT' } };
const form = {
  id: 'form', name: 'Verordnung', version: '1.0.0', locales: { en: {} }, bindings: {},
  sourceTemplates: [{ alias: 't', id: 't.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
  layout: { type: 'form', children: [
    { type: 'container', id: 'activities', label: 'Verordnung', repeatable: true, repeatMin: 1, repeatMax: -1, requiredWithin: '/order', children: [drug] },
    { type: 'input-text', id: 'note', name: 'note', label: 'Notiz', required: true, binding: { templateAlias: 't', path: '/note', rmType: 'DV_TEXT' } },
  ] },
} as any;
const node = (canonical: any, id: string): any => {
  const find = (item: any): any => (item.id === id ? item : (item.children ?? []).map(find).find(Boolean));
  return find(canonical.layout);
};

it('opening and saving a form keeps what is mandatory only within a part', () => {
  const saved = formBuilderToCanonical(canonicalToFormBuilder(form), form);
  expect(node(saved, 'activities')).toMatchObject({ requiredWithin: '/order', repeatMin: 1 });
  expect(node(saved, 'drug')).toMatchObject({ requiredWithin: '/order' });
  expect(node(saved, 'drug').required).toBeFalsy();
  expect(node(saved, 'note')).toMatchObject({ required: true });
  expect(node(saved, 'note')).not.toHaveProperty('requiredWithin');
});

it('an author can make such a field mandatory for good', () => {
  const items = canonicalToFormBuilder(form).map((item) => (item.id === 'drug' ? { ...item, required: true } : item));
  expect(node(formBuilderToCanonical(items, form), 'drug')).toMatchObject({ requiredWithin: '/order', required: true });
});

it('a field dragged from the palette brings the rule along', () => {
  const field = { fieldName: 't_drug', technicalName: 'drug', label: 'Arzneimittel', rmType: 'DV_TEXT', openehrPath: '/order/activity/drug', templateAlias: 't', required: false, requiredWithin: '/order' };
  const drag = templateDrag(field);
  const [saved] = (formBuilderToCanonical([drag.onCreate(drag.data)], form).layout as any).children[0].children;
  expect(saved).toMatchObject({ requiredWithin: '/order', required: false });
});

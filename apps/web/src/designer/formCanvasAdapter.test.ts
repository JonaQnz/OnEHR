import { describe, expect, it } from 'vitest';
import {
  adoptAppliedTemplate,
  canonicalToCanvas,
  canvasToCanonical,
  normalizeCanvasItems,
  readCanvasLayout,
} from './formCanvasAdapter';

// Same fixture shape as adapters/formBuilderAdapter.optionsRoundtrip.test.ts:
// a single Dropdown bound into an openEHR template.
function formWith(options: any[] = []) {
  return {
    id: 'diag-form', name: 'Diagnose', version: '1.0.0',
    sourceTemplates: [{ alias: 'diag', id: 'diag.v1', version: '1.0.0', type: 'openEhrWebTemplate' }],
    locales: { en: {} },
    bindings: {},
    layout: {
      type: 'form',
      children: [{
        id: 'diagnosestatus', type: 'input-select', name: 'diagnosestatus', label: 'Diagnosestatus', uiElement: 'Dropdown',
        binding: { templateAlias: 'diag', path: '/content/data/items[at0004]', rmType: 'DV_CODED_TEXT' },
        options,
      }],
    },
  } as any;
}

describe('formCanvasAdapter: canvas round-trip', () => {
  it('canonical -> canvas -> canonical keeps layout ids, labels and options', () => {
    const canonical = formWith([
      { value: 'at0016', text: 'Vorläufig', rmValue: 'Preliminary' },
      { value: 'at0017', text: 'In Bearbeitung', rmValue: 'Working' },
    ]);
    const items = canonicalToCanvas(canonical);
    const roundtripped = canvasToCanonical(items, canonical);
    const field = (roundtripped.layout as any).children[0].children[0];
    expect(field.id).toBe('diagnosestatus');
    expect(field.label).toBe('Diagnosestatus');
    expect(field.options.map((o: any) => o.text)).toEqual(['Vorläufig', 'In Bearbeitung']);
  });
});

describe('formCanvasAdapter: readCanvasLayout', () => {
  it('parses a JSON string layout', () => {
    const layout = [{ id: 'a', element: 'TextInput', text: 'Text: A' }];
    expect(readCanvasLayout({ layout: JSON.stringify(layout) })).toEqual(layout);
  });

  it('returns [] for invalid JSON', () => {
    expect(readCanvasLayout({ layout: '{not json' })).toEqual([]);
  });

  it('returns [] when the layout is not an array', () => {
    expect(readCanvasLayout({ layout: { type: 'form', children: [] } })).toEqual([]);
    expect(readCanvasLayout(undefined)).toEqual([]);
  });

  it('maps IframeField to a CustomElement', () => {
    const result = readCanvasLayout({
      layout: [{ id: 'iframe-1', element: 'IframeField', text: 'Iframe' }],
    });
    expect(result[0]).toEqual({
      id: 'iframe-1', element: 'CustomElement', text: 'Iframe', type: 'custom', custom: true,
    });
  });
});

describe('formCanvasAdapter: normalizeCanvasItems', () => {
  it('fixes the text prefix and the FieldSet trailing null, then reports no further change', () => {
    const items = [
      { id: 'field-1', element: 'TextInput', label: 'Name', text: 'Name' },
      {
        id: 'group-1', element: 'FieldSet', label: 'Gruppe',
        childItems: [{ id: 'child-1' }, null, { id: 'child-2' }, null],
      },
    ];
    expect(normalizeCanvasItems(items)).toBe(true);
    expect(items[0].text).toBe('Text: Name');
    expect(items[1].childItems).toEqual([{ id: 'child-1' }, { id: 'child-2' }, null]);
    expect(normalizeCanvasItems(items)).toBe(false);
  });
});

describe('formCanvasAdapter: adoptAppliedTemplate', () => {
  const canonical = formWith([{ value: 'at0016', text: 'Vorläufig' }]);
  // The apply-template API returns a server form carrying canonical_json.
  const apiForm = { id: 'diag-form', name: 'Diagnose', canonical_json: canonical };

  it('accepts an apply-template response of the shape { form }', () => {
    const adopted = adoptAppliedTemplate({ form: apiForm });
    expect(adopted.form).toBe(apiForm);
    expect(adopted.items).toEqual(canonicalToCanvas(canonical));
  });

  it('accepts a bare form', () => {
    const adopted = adoptAppliedTemplate(apiForm);
    expect(adopted.form).toBe(apiForm);
    expect(adopted.items).toEqual(canonicalToCanvas(canonical));
  });
});

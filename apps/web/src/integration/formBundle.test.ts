import { describe, expect, it } from 'vitest';
import { bundleFileName, groupByType, isFormBundle } from './formBundle';

describe('formBundle helpers', () => {
  it('recognises packages with and without earlier versions, nothing else', () => {
    expect(isFormBundle({ bundleVersion: '2.0' })).toBe(true);
    expect(isFormBundle({ bundleVersion: '2.1' })).toBe(true);
    expect(isFormBundle({ bundleVersion: '3.0' })).toBe(false);
    expect(isFormBundle({ exportVersion: '1.0', form: {} })).toBe(false);
    expect(isFormBundle(null)).toBe(false);
  });

  it('groups items in import order and drops empty groups', () => {
    const groups = groupByType([
      { type: 'composition' as const, key: 'a' },
      { type: 'terminology' as const, key: 'b' },
      { type: 'form' as const, key: 'c' },
      { type: 'form' as const, key: 'd' },
    ]);
    expect(groups.map((group) => [group.label, group.items.length])).toEqual([
      ['Eigene Terminologien', 1],
      ['Formulare', 2],
      ['Kompositionen', 1],
    ]);
  });

  it('builds a safe download file name', () => {
    expect(bundleFileName('Aufnahme / Station 3', '1.2.0')).toBe('Aufnahme_Station_3_1.2.0_Paket.json');
    expect(bundleFileName('  ', '')).toBe('Formular_v_Paket.json');
  });
});

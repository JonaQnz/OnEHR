import { describe, expect, it } from 'vitest';
import { hasCanonicalDefinition } from './formRecord';

describe('hasCanonicalDefinition', () => {
  it('accepts a form record with a canonical definition', () => {
    expect(hasCanonicalDefinition({ id: 'f1', canonical_json: { revision: 1 } })).toBe(true);
  });

  it.each([
    ['an error payload', { error: 'Unauthorized' }],
    ['a wrapped response', { message: 'Form saved', form: { canonical_json: {} } }],
    ['a null canonical_json', { id: 'f1', canonical_json: null }],
    ['a string canonical_json', { id: 'f1', canonical_json: '{}' }],
    ['null', null],
    ['undefined', undefined],
  ])('rejects %s', (_label, value) => {
    expect(hasCanonicalDefinition(value)).toBe(false);
  });
});

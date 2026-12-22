import { useState } from 'react';
import { expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { COMPOSITION_SCHEMA_VERSION, normalizeCompositionDefinition, type CompositionFormBlock } from 'core';
import { SectionBehaviorFields } from './SectionBehaviorFields';

let current: CompositionFormBlock;
function Host({ start }: { start: Partial<CompositionFormBlock> }) {
  const [block, setBlock] = useState<CompositionFormBlock>({ id: 'b', type: 'form', formId: 'f', ...start });
  current = block;
  // The designer saves without undefined entries.
  normalizeCompositionDefinition(JSON.parse(JSON.stringify({ schemaVersion: COMPOSITION_SCHEMA_VERSION, pages: [{ id: 'p', title: 'p', blocks: [block] }] })));
  return <SectionBehaviorFields block={block} onChange={(change) => setBlock((value) => ({ ...value, ...change }))} />;
}
const select = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const saved = () => JSON.parse(JSON.stringify(current));

it('only leads to combinations the runtime accepts', () => {
  render(<Host start={{ manualAdd: true, requireAtLeastOne: true, load: 'provider' }} />);
  select(/Was ermöglicht/, 'view');
  expect(saved()).toEqual({ id: 'b', type: 'form', formId: 'f', mode: 'view' });
  expect(screen.queryByLabelText(/Startwerte|Daten vorausfüllen|noch kein Dokument/)).toBeNull();

  select(/Was ermöglicht/, 'edit');
  expect(screen.getByLabelText(/mehreren passenden/)).toHaveValue('ask');
  select(/noch kein Dokument/, 'none');
  select(/mehreren passenden/, 'latest');
  expect(saved()).toMatchObject({ mode: 'edit', whenMissing: 'none', onMultiple: 'latest' });

  select(/Was ermöglicht/, 'create');
  expect(saved()).toEqual({ id: 'b', type: 'form', formId: 'f', mode: 'create' });
  expect(screen.queryByLabelText(/mehreren passenden/)).toBeNull();
  select(/Startwerte/, 'provider');
  select(/mehreren passenden/, 'ask');
  select(/Startwerte/, 'never');
  expect(saved()).toMatchObject({ mode: 'create', load: 'never' });
  expect(saved()).not.toHaveProperty('onMultiple');

  select(/Was ermöglicht/, '');
  expect(saved()).toEqual({ id: 'b', type: 'form', formId: 'f' });
});

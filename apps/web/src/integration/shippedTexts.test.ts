import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import english from '../../../../packages/core/locales/en.json';

// The cards are translated when the module is read, so the language is set before.
beforeAll(async () => {
  vi.resetModules();
  const { registerMessages, setLanguageSource } = await import('core');
  registerMessages('en', english);
  setLanguageSource(() => 'en');
});
afterAll(() => { vi.resetModules(); });

it('opens every shipped package for an English reader', async () => {
  const { loadPackage, starters } = await import('./hub');
  expect(starters.map((card) => card.name)).toContain('Vital signs');
  for (const card of starters) await expect(loadPackage(card), card.name).resolves.toHaveProperty('manifest.version', card.version);
});

it('shows a new script with an English comment and leaves written ones alone', async () => {
  const { DEFAULT_COMPOSITION_SCRIPT_SOURCE, DEFAULT_FORM_SCRIPT_SOURCE } = await import('core');
  const { scriptToEdit } = await import('../scripting/editor/startingScript');
  expect(scriptToEdit(DEFAULT_FORM_SCRIPT_SOURCE)).toContain('  // Logic of this form\n');
  expect(scriptToEdit(DEFAULT_COMPOSITION_SCRIPT_SOURCE)).toContain('  // Control the composition');
  expect(scriptToEdit('// Formularspezifische Logik')).toBe('// Formularspezifische Logik');
});

import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { VersionConflictDialog } from './VersionConflictDialog';

const input = (id: string, label: string, extra = {}) => ({ id, type: 'input-text', label, ...extra });
const form = {
  locales: {},
  layout: { type: 'form', children: [
    input('name', 'Diagnose'), input('comment', 'Kommentar'), input('site', 'Seite'), input('status', 'Status', { defaultValue: 'aktiv' }),
    { id: 'rows', type: 'container', label: 'Medikamente', repeatable: true, repeatMin: 0, repeatMax: -1, children: [input('drug', 'Wirkstoff'), input('dose', 'Dosis')] },
  ] },
} as never;
const row = (label: string) => within(screen.getByText(label).closest('fieldset')!);

it('suggests what only one side changed and insists on a decision where both did', () => {
  const onApply = vi.fn();
  render(<VersionConflictDialog form={form} author="Dr. B" onCancel={() => {}} onApply={onApply}
    base={{ name: 'Hypertonie', comment: 'alt', site: 'links' }}
    mine={{ name: 'Arterielle Hypertonie', comment: 'alt', site: 'rechts', status: 'aktiv', rows: [{ drug: 'A', dose: '1' }] }}
    current={{ name: 'Bluthochdruck', comment: 'neu', site: 'links' }} />);
  expect(screen.getByRole('dialog')).toHaveTextContent('Der aktuelle Stand ist von Dr. B');
  // A default the editor added is no difference.
  expect(screen.queryByText('Status')).toBeNull();
  expect(row('Kommentar').getByLabelText(/Aktueller Stand/)).toBeChecked();
  expect(row('Seite').getByLabelText(/Meine Eingabe/)).toBeChecked();
  expect(row('Medikamente').getByLabelText(/Meine Eingabe/)).toBeChecked();
  expect(screen.getByText('Wirkstoff: A · Dosis: 1')).toBeInTheDocument();
  expect(row('von beiden geändert').getAllByRole('radio').some((radio) => (radio as HTMLInputElement).checked)).toBe(false);

  const apply = screen.getByText('Übernehmen und weiter bearbeiten');
  expect(apply).toBeDisabled();
  fireEvent.click(row('von beiden geändert').getByLabelText(/Meine Eingabe/));
  fireEvent.click(row('Medikamente').getByLabelText(/Aktueller Stand/));
  fireEvent.click(apply);
  expect(onApply).toHaveBeenCalledWith({ name: 'Arterielle Hypertonie', comment: 'neu', site: 'rechts', status: 'aktiv' });
});

it('suggests nothing without a common starting point', () => {
  render(<VersionConflictDialog form={form} onCancel={() => {}} onApply={() => {}} mine={{ name: 'A' }} current={{ name: 'B' }} />);
  expect(screen.getAllByRole('radio').some((radio) => (radio as HTMLInputElement).checked)).toBe(false);
  expect(screen.getByText('Noch eine Angabe auswählen')).toBeInTheDocument();
});

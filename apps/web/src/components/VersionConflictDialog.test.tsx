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
  expect(row('Medikamente · neuer Eintrag').getByLabelText(/Meine Eingabe/)).toBeChecked();
  expect(screen.getByText('Wirkstoff: A · Dosis: 1')).toBeInTheDocument();
  // The starting point is shown, for the reader to see who changed what.
  expect(row('Kommentar').getByText(/Ursprünglich: alt/)).toBeInTheDocument();
  expect(row('von beiden geändert').getAllByRole('radio').some((radio) => (radio as HTMLInputElement).checked)).toBe(false);

  const apply = screen.getByText('Übernehmen und weiter bearbeiten');
  expect(apply).toBeDisabled();
  fireEvent.click(row('von beiden geändert').getByLabelText(/Meine Eingabe/));
  fireEvent.click(row('Medikamente · neuer Eintrag').getByLabelText(/Aktueller Stand/));
  fireEvent.click(apply);
  expect(onApply).toHaveBeenCalledWith({ name: 'Arterielle Hypertonie', comment: 'neu', site: 'rechts', status: 'aktiv', rows: [] });
});

it('names a value that equals the default where a document already exists', () => {
  const onApply = vi.fn();
  render(<VersionConflictDialog form={form} existing onCancel={() => {}} onApply={onApply}
    base={{ name: 'Hypertonie' }} mine={{ name: 'Hypertonie', status: 'aktiv' }} current={{ name: 'Bluthochdruck' }} />);
  expect(row('Status').getByLabelText(/Meine Eingabe/)).toBeChecked();
  fireEvent.click(screen.getByText('Übernehmen und weiter bearbeiten'));
  expect(onApply).toHaveBeenCalledWith({ name: 'Bluthochdruck', status: 'aktiv' });
});

const entries = (...items: string[][]) => ({ rows: items.map(([drug, dose]) => ({ drug, dose })) });

it('decides repeated entries one by one', () => {
  const onApply = vi.fn();
  render(<VersionConflictDialog form={form} onCancel={() => {}} onApply={onApply}
    base={entries(['Ramipril', '5'], ['ASS', '100'], ['Metformin', '500'])}
    mine={entries(['Ramipril', '10'], ['ASS', '100'], ['Metformin', '850'], ['Bisoprolol', '2,5'])}
    current={entries(['Ramipril', '5'], ['Metformin', '1000'])} />);
  // Only mine: suggested. Removed elsewhere: suggested and named as such.
  expect(row('Medikamente · Eintrag 1').getByLabelText(/Meine Eingabe/)).toBeChecked();
  expect(row('Medikamente · Eintrag 2').getByLabelText(/Aktueller Stand.*entfernt/)).toBeChecked();
  expect(row('Medikamente · neuer Eintrag').getByLabelText(/Aktueller Stand.*nicht vorhanden/)).not.toBeChecked();
  expect(row('von beiden geändert').getByText(/Ursprünglich: Wirkstoff: Metformin · Dosis: 500/)).toBeInTheDocument();
  expect(screen.getByText('Noch eine Angabe auswählen')).toBeInTheDocument();
  fireEvent.click(row('von beiden geändert').getByLabelText(/Aktueller Stand/));
  fireEvent.click(screen.getByText('Übernehmen und weiter bearbeiten'));
  expect(onApply).toHaveBeenCalledWith(entries(['Ramipril', '10'], ['Metformin', '1000'], ['Bisoprolol', '2,5']));
});

it('asks when both sides added a similar entry', () => {
  render(<VersionConflictDialog form={form} onCancel={() => {}} onApply={() => {}}
    base={entries()} mine={entries(['ASS', '100'])} current={entries(['ASS', '50'])} />);
  expect(screen.getAllByText('ähnlicher Eintrag auf beiden Seiten')).toHaveLength(2);
  expect(screen.getByText('Noch 2 Angaben auswählen')).toBeInTheDocument();
});

it('compares the whole list where entries cannot be told apart', () => {
  const onApply = vi.fn();
  const current = entries(['E', '5'], ['F', '6']);
  render(<VersionConflictDialog form={form} onCancel={() => {}} onApply={onApply}
    base={entries(['A', '1'], ['B', '2'])} mine={entries(['C', '3'], ['D', '4'])} current={current} />);
  const whole = within(screen.getByText('Medikamente').closest('fieldset')!);
  expect(whole.getByText('Wirkstoff: B · Dosis: 2')).toBeInTheDocument();
  fireEvent.click(whole.getByLabelText(/Aktueller Stand/));
  fireEvent.click(screen.getByText('Übernehmen und weiter bearbeiten'));
  expect(onApply).toHaveBeenCalledWith(current);
});

it('suggests nothing without a common starting point', () => {
  render(<VersionConflictDialog form={form} onCancel={() => {}} onApply={() => {}} mine={{ name: 'A' }} current={{ name: 'B' }} />);
  expect(screen.getAllByRole('radio').some((radio) => (radio as HTMLInputElement).checked)).toBe(false);
  expect(screen.getByText('Noch eine Angabe auswählen')).toBeInTheDocument();
});

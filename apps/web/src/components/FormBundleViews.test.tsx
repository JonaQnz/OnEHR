import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BundleImportDialog } from './FormBundleViews';
import type { BundlePlan } from '../integration/formBundle';

function plan(overrides: Partial<BundlePlan> = {}): BundlePlan {
  return {
    valid: true,
    bundle: { name: 'Aufnahme', version: '1.0.0', description: '', createdAt: '2026-12-21T10:00:00.000Z', source: { instance: 'quelle' } },
    entries: [
      { key: 'template:vitals.v1', type: 'template', name: 'vitals.v1', version: '1.0.0', action: 'reuse', blocking: false, message: 'Template vorhanden.' },
      { key: 'form:sub', type: 'form', name: 'Vitalwerte', version: '1.0.0', action: 'create', blocking: false, message: 'Wird als Entwurf angelegt.' },
      { key: 'form:root', type: 'composition', name: 'Aufnahme', version: '1.0.0', action: 'create', blocking: false, message: 'Wird als Entwurf angelegt.' },
    ],
    summary: { create: 2, reuse: 1, conflict: 0, reference: 0, blocking: 0 },
    errors: [],
    ...overrides,
  };
}

describe('BundleImportDialog', () => {
  it('shows the dry-run plan grouped by type and confirms on click', async () => {
    const onConfirm = vi.fn();
    render(<BundleImportDialog plan={plan()} importing={false} error="" onConfirm={onConfirm} onClose={() => {}} />);
    expect(screen.getByRole('region', { name: 'openEHR-Templates' })).toHaveTextContent('Vorhanden');
    expect(screen.getByRole('region', { name: 'Kompositionen' })).toHaveTextContent('Aufnahme');
    expect(screen.getByText('2 Neu')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Import bestätigen' }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('publishes only when asked to', async () => {
    const onConfirm = vi.fn();
    render(<BundleImportDialog plan={plan()} importing={false} error="" onConfirm={onConfirm} onClose={() => {}} />);
    await userEvent.click(screen.getByRole('checkbox', { name: /direkt veröffentlichen/ }));
    expect(screen.getByText(/wird abgelöst/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Import bestätigen' }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('disables the import when the plan has blocking entries', () => {
    const blocked = plan({
      valid: false,
      entries: [{ key: 'script-connector:lab', type: 'script-connector', name: 'Labor', version: '', action: 'conflict', blocking: true, message: 'Plugin fehlt.' }],
      summary: { create: 0, reuse: 0, conflict: 1, reference: 0, blocking: 1 },
    });
    render(<BundleImportDialog plan={blocked} importing={false} error="" onConfirm={() => {}} onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Import bestätigen' })).toBeDisabled();
    expect(screen.getByText('Blockiert')).toBeInTheDocument();
    expect(screen.getByText('1 blockierend')).toBeInTheDocument();
  });
});

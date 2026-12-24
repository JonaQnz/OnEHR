import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { SharedLinkField } from './SharedLinkField';

it('shows the link as a QR code on request, unless it is too long for one', () => {
  const { rerender } = render(<SharedLinkField link={{ url: 'https://onehr.example.de/p/abc', label: 'Patientenlink' }} />);
  expect(screen.queryByRole('img')).toBeNull();
  fireEvent.click(screen.getByText('QR-Code'));
  expect(screen.getByRole('img', { name: 'QR-Code: Patientenlink' }).querySelector('path')!.getAttribute('d')).toMatch(/^M4 4h1v1h-1z/);
  rerender(<SharedLinkField link={{ url: `https://onehr.example.de/${'x'.repeat(300)}`, label: 'Patientenlink' }} />);
  expect(screen.queryByText('QR-Code')).toBeNull();
});

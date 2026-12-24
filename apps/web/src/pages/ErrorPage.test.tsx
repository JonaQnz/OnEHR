import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ErrorPage from './ErrorPage';

const show = (message: string) => {
  const Broken = () => { throw new Error(message); };
  render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <Broken />, errorElement: <ErrorPage /> }])} />);
};
beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });

it('explains a broken page in plain words and offers a way out', () => {
  show('Cannot read properties of undefined (reading "Max Muster")');
  expect(screen.getByRole('alert')).toHaveTextContent('Hier ist etwas schiefgegangen');
  expect(screen.getByRole('alert')).not.toHaveTextContent('Muster');
  expect(screen.getByRole('button', { name: 'Neu laden' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Zur Startseite' })).toHaveAttribute('href', '/');
});

it.each([
  ['Chrome', 'Failed to fetch dynamically imported module: https://x/assets/LiveForm-1a.js'],
  ['Firefox', 'error loading dynamically imported module: https://x/assets/LiveForm-1a.js'],
  ['Safari', 'Importing a module script failed.'],
  ['Safari, given a page instead', "'text/html' is not a valid JavaScript MIME type."],
  ['styles', 'Unable to preload CSS for /assets/LiveForm-1a.css'],
])('asks to reload when a part of the app did not arrive, as after an update (%s)', (_browser, message) => {
  show(message);
  expect(screen.getByRole('alert')).toHaveTextContent('Meist gibt es eine neue Version');
});

it('sends a patient to the practice and not to our start page', () => {
  window.history.replaceState(null, '', '/p/token');
  show('broken');
  expect(screen.getByRole('alert')).toHaveTextContent('an Ihre Praxis');
  expect(screen.queryByRole('link')).toBeNull();
});

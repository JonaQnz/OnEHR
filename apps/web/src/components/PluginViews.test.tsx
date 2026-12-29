import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import PluginViews from './PluginViews';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const contribution = { pluginId: 'demo', extensionPoint: 'ui', key: 'demo', slot: 'session', label: 'Demo', actionId: 'demo.view', actions: [{ actionId: 'demo.save' }, { actionId: 'demo.print', readsOnly: true }] };

function server(view: unknown, results: Record<string, unknown> = {}) {
  const calls: { action: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (!init?.method) return Response.json({ contributions: [contribution, { ...contribution, key: 'page', slot: 'plugin', label: 'Andere Stelle' }] });
    const action = url.split('/').pop()!;
    calls.push({ action, body: JSON.parse(String(init.body)) });
    return Response.json(action === 'demo.view' ? { view } : results[action] ?? {});
  }));
  return calls;
}
const context = { sessionId: 's1', form: { name: 'groß' }, data: { a: 1 } };

it('draws building blocks and sends what was entered, then draws the view again', async () => {
  const calls = server({ blocks: [
    { type: 'text', text: '<img src=x onerror=alert(1)>', tone: 'warning' },
    { type: 'stats', items: [{ label: 'Offen', value: 3 }] },
    { type: 'table', columns: ['Name'], rows: [{ cells: [{ text: 'Eins', tone: 'good' }], buttons: [{ actionId: 'demo.unknown', label: 'Nicht erklärt' }] }] },
    { type: 'form', fields: [{ name: 'days', label: 'Tage', type: 'number', value: 7 }, { name: 'ok', label: 'Einverstanden', type: 'checkbox' }], submit: { actionId: 'demo.save', label: 'Speichern' } },
    { type: 'hologram' },
  ] }, { 'demo.save': { message: 'Gespeichert.', share: { url: '/p/abc', label: 'Link' } } });
  render(<PluginViews slot="session" context={context} />);
  expect(await screen.findByText('<img src=x onerror=alert(1)>')).toBeInTheDocument();
  expect(document.querySelector('img')).toBeNull();
  expect(screen.queryByText('Andere Stelle')).not.toBeInTheDocument();
  expect(screen.getByText('Nicht erklärt')).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Tage'), { target: { value: '14' } });
  fireEvent.click(screen.getByLabelText('Einverstanden'));
  fireEvent.click(screen.getByText('Speichern'));
  expect(await screen.findByText('Gespeichert.')).toBeInTheDocument();
  expect(screen.getByLabelText('Link')).toHaveValue(`${window.location.origin}/p/abc`);
  expect(calls.map((call) => call.action)).toEqual(['demo.view', 'demo.save', 'demo.view']);
  expect(calls[1].body).toEqual({ sessionId: 's1', data: { a: 1 }, input: { days: 14, ok: true } });
});

it('keeps only reading actions once the form is closed', async () => {
  server({ blocks: [{ type: 'buttons', buttons: [{ actionId: 'demo.save', label: 'Ändern' }, { actionId: 'demo.print', label: 'Drucken' }] }] });
  render(<PluginViews slot="session" context={context} locked />);
  expect(await screen.findByText('Ändern')).toBeDisabled();
  expect(screen.getByText('Drucken')).toBeEnabled();
});

it('runs a page of the plugin in a closed frame that reaches only the declared actions', async () => {
  const calls = server({ html: '<p>Eigene Seite</p>' }, { 'demo.save': { message: 'ok', data: { n: 1 }, internal: 'x' } });
  render(<PluginViews slot="session" context={context} />);
  const frame = await screen.findByTitle('Demo') as HTMLIFrameElement;
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('src')).toBe('/plugin-frame.html');
  const target = frame.contentWindow!;
  const answers = vi.spyOn(target, 'postMessage').mockImplementation(() => undefined);
  fireEvent.load(frame);
  expect(answers).toHaveBeenCalledWith({ onehr: 'page', html: '<p>Eigene Seite</p>' }, '*');
  const say = (data: unknown, source: Window = target) => act(() => { window.dispatchEvent(new MessageEvent('message', { data, source })); });
  say({ onehr: 'run', id: 1, actionId: 'demo.save', input: { x: 1 } });
  await waitFor(() => expect(answers).toHaveBeenCalledWith({ onehr: 'result', id: 1, result: { data: { n: 1 }, message: 'ok' } }, '*'));
  say({ onehr: 'run', id: 2, actionId: 'demo.other' });
  await waitFor(() => expect(answers).toHaveBeenLastCalledWith(expect.objectContaining({ id: 2, error: expect.stringContaining('nicht zur Verfügung') }), '*'));
  say({ onehr: 'run', id: 3, actionId: 'demo.save' }, window);
  say({ onehr: 'size', height: 1e9 });
  expect(frame.style.height).toBe('2400px');
  expect(calls.filter((call) => call.action !== 'demo.view')).toHaveLength(1);
});

it('a broken view does not take the page down', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  server({ blocks: [{ type: 'stats', items: [{ label: 'x', value: { not: 'text' } }] }] });
  render(<><p>Formular</p><PluginViews slot="session" context={context} /></>);
  expect(await screen.findByText(/fehlerhaft/)).toBeInTheDocument();
  expect(screen.getByText('Formular')).toBeInTheDocument();
});

it('puts proposed values into the open form, but not into a closed one', async () => {
  server({ blocks: [{ type: 'buttons', buttons: [{ actionId: 'demo.print', label: 'Übernehmen' }] }] }, { 'demo.print': { formValues: { puls: 74 }, message: 'Übernommen.' } });
  const take = vi.fn();
  const { rerender } = render(<PluginViews slot="session" context={context} onFormValues={take} />);
  fireEvent.click(await screen.findByText('Übernehmen'));
  expect(await screen.findByText('Übernommen.')).toBeInTheDocument();
  expect(take.mock.calls).toEqual([[{ puls: 74 }]]);
  await waitFor(() => expect(screen.getByText('Übernehmen')).toBeEnabled());
  rerender(<PluginViews slot="session" context={context} onFormValues={take} locked />);
  fireEvent.click(screen.getByText('Übernehmen'));
  await waitFor(() => expect(screen.getByText('Übernehmen')).toBeEnabled());
  expect(take).toHaveBeenCalledTimes(1);
});

it('leaves a page of the plugin alone at the first save and draws it again when the form is sent', async () => {
  const calls = server({ html: '<p>Eigene Seite</p>' });
  const at = (status: string) => <PluginViews slot="session" context={{ ...context, metadata: { status } }} />;
  const { rerender } = render(at('draft'));
  const frame = await screen.findByTitle('Demo');
  rerender(at('in_progress'));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByTitle('Demo')).toBe(frame);
  expect(calls).toHaveLength(1);
  rerender(at('submitted'));
  await waitFor(() => expect(calls).toHaveLength(2));
  await waitFor(() => expect(screen.getByTitle('Demo')).not.toBe(frame));
});

it('draws building blocks again with every status', async () => {
  const calls = server({ blocks: [{ type: 'text', text: 'Stand' }] });
  const { rerender } = render(<PluginViews slot="session" context={{ ...context, metadata: { status: 'draft' } }} />);
  await screen.findByText('Stand');
  rerender(<PluginViews slot="session" context={{ ...context, metadata: { status: 'ready' } }} />);
  await waitFor(() => expect(calls).toHaveLength(2));
});

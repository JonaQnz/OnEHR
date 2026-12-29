import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import * as iframePlugin from 'formbuilder-plugin-iframe/frontend';

let Runtime: any;
iframePlugin.registerFrontendPlugin({ registerField: () => undefined, registerRenderer: ({ renderer }: any) => { Runtime = renderer; } } as any);
const show = (url: string) => { const view = render(<Runtime node={{ label: 'Merkblatt', props: { url, height: '300' } }} />); return view.container.querySelector('iframe'); };

it('shows a web page that works but cannot replace the form', () => {
  const frame = show('example.org/blatt?a=1')!;
  expect(frame.src).toBe('https://example.org/blatt?a=1');
  expect(frame.getAttribute('sandbox')).toContain('allow-same-origin');
  expect(frame.getAttribute('sandbox')).not.toContain('top-navigation');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.style.height).toBe('300px');
  expect(screen.getByTitle('Merkblatt')).toBe(frame);
  expect(show('localhost:8443/x')!.src).toBe('https://localhost:8443/x');
});

it('gives pages of onEHR itself no rights, and refuses anything but web addresses', () => {
  expect(show(`${window.location.origin}/plugins`)!.getAttribute('sandbox')).not.toContain('allow-same-origin');
  for (const url of ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'file:///etc/passwd', '', ' ']) expect(show(url)).toBeNull();
});

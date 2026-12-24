import { expect, it } from 'vitest';
import { qrCode } from './qrCode';

const draw = (text: string) => qrCode(text)!.map((row) => row.map((dark) => (dark ? '#' : '.')).join(''));

it('picks the size by length and draws the fixed patterns', () => {
  expect(draw('a')).toHaveLength(21);
  expect(draw('x'.repeat(14))).toHaveLength(21);
  expect(draw('x'.repeat(15))).toHaveLength(25);
  expect(draw('x'.repeat(213))).toHaveLength(57);
  expect(qrCode('x'.repeat(214))).toBeUndefined();
  const code = draw('https://onehr.example.de/p/W7HIqnu7OPkO0Q1yWIGqho1MYzqvH6pvI6VaUC4rQEo');
  for (const row of [code[0], code.at(-7)!]) expect(row.startsWith('#######.')).toBe(true);
  expect(code[0].endsWith('.#######')).toBe(true);
  expect(code[6].slice(8, -8)).toMatch(/^(#\.)*#$/);
});

// The whole pattern was read back with a scanner (Apple Vision) when this was written; this keeps it that way.
it('draws the same code as when it was checked with a scanner', async () => {
  const digest = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(draw(text).join('\n')))).slice(0, 6), (byte) => byte.toString(16).padStart(2, '0')).join('');
  expect(await digest('https://onehr.example.de/p/abc')).toBe('ac48a7126884');
  expect(await digest('ü'.repeat(90))).toBe('9522d5ba5c67');
});

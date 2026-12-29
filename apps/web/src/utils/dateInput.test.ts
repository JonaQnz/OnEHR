import { expect, it } from 'vitest';
import { dateInputValue } from './dateInput';

it('shows what the browser can show and converts a time with a time zone', () => {
  expect(dateInputValue('datetime-local', '2026-03-01T10:15')).toEqual({ value: '2026-03-01T10:15' });
  expect(dateInputValue('datetime-local', '2026-03-01T10:15:00.0')).toEqual({ value: '2026-03-01T10:15:00.0' });
  expect(dateInputValue('datetime-local', undefined)).toEqual({ value: '' });
  expect(dateInputValue('text', '2019-05')).toEqual({ value: '2019-05' });
  const local = new Date('2026-03-01T09:15:00Z');
  const shown = [local.getHours(), local.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
  for (const stored of ['2026-03-01T09:15:00Z', '2026-03-01T09:15Z', '2026-03-01T10:15+01:00', '2026-03-01T09:15:00.0Z', '2026-03-01T10:15:00+01:00', '2026-03-01T10:15:00,000+01', '2026-03-01T10:15:00+0100']) {
    expect(dateInputValue('datetime-local', stored).value).toMatch(new RegExp(`T${shown}$`));
  }
});

it('reports a value the field cannot show instead of looking empty', () => {
  expect(dateInputValue('datetime-local', '2019-05')).toEqual({ value: '', stored: '2019-05' });
  expect(dateInputValue('date', '2019')).toEqual({ value: '', stored: '2019' });
  expect(dateInputValue('time', '10:15:00+01:00')).toEqual({ value: '', stored: '10:15:00+01:00' });
});

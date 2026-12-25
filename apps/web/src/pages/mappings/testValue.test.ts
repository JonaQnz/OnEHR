import { expect, it } from 'vitest';
import { choicesOf, fromLocalMoment, readableContent, refusalText, takesCode, toLocalMoment, unitTitle, valueKind } from './testValue';

const field = (rmType: string, extra = {}) => ({ flatPath: 'doc/x', rmType, ...extra });

it('picks the control that fits the data type', () => {
  expect(['DV_TEXT', 'DV_QUANTITY', 'DV_DURATION', 'DV_DATE', 'DV_DATE_TIME', 'DV_TIME', 'DV_BOOLEAN'].map((rmType) => valueKind(field(rmType)))).toEqual(['text', 'number', 'number', 'date', 'moment', 'time', 'choice']);
  expect(valueKind(field('DV_CODED_TEXT', { options: [{ code: 'at1', text: 'Aktiv' }] }))).toBe('choice');
  expect(valueKind(field('DV_MULTIMEDIA')), 'onEHR cannot fill it').toBeUndefined();
  expect(valueKind({ flatPath: 'ctx/composer_name', rmType: 'DV_TEXT' }), 'belongs to the document').toBeUndefined();
});

it('offers yes and no, unless the template permits only one of them', () => {
  expect(choicesOf(field('DV_BOOLEAN')).map(({ text }) => text)).toEqual(['Ja', 'Nein']);
  expect(choicesOf(field('DV_BOOLEAN', { options: [{ code: 'true', text: 'true' }] })).map(({ text }) => text)).toEqual(['Ja']);
});

it('only texts without a selection take a code along', () => {
  expect([field('DV_TEXT'), field('DV_CODED_TEXT'), field('DV_CODED_TEXT', { options: [{ code: 'at1', text: 'Aktiv' }] }), field('DV_QUANTITY')].map(takesCode)).toEqual([true, true, false, false]);
});

it('keeps the moment when it goes through a date field', () => {
  expect(fromLocalMoment(toLocalMoment('2026-07-01T10:30:00Z'))).toBe('2026-07-01T10:30:00Z');
  expect([toLocalMoment(''), fromLocalMoment('')]).toEqual(['', '']);
});

it('shows dates from FHIR the way the fields do, and leaves the rest alone', () => {
  expect(readableContent('2026-07-01')).toBe('01.07.2026');
  expect(readableContent('2026-07-01T10:30:00+02:00')).toBe(new Date('2026-07-01T08:30:00Z').toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }));
  expect(['J45.9', '120.5', '2026'].map(readableContent)).toEqual(['J45.9', '120.5', '2026']);
  expect(unitTitle('mm[Hg]')).toBe('mmHg');
});

it('says why EHRbase refused a value without the technical path', () => {
  const place = '/content[openEHR-EHR-OBSERVATION.blood_pressure.v2]/data[at0001]/items[at0004]/value';
  expect(refusalText(`${place}: The value 5000.0 must be at least 0 and less than 1,000, ${place}: The value 5000.0 must be at least 0 and less than 1,000`))
    .toBe('EHRbase nimmt das Dokument so nicht an. Der Wert muss mindestens 0 und kleiner als 1.000 sein.');
  expect(refusalText(`${place}: The value 9 must be at most 8.5`)).toBe('EHRbase nimmt das Dokument so nicht an. Der Wert muss höchstens 8,5 sein.');
  expect(refusalText('Something else')).toBe('EHRbase nimmt das Dokument so nicht an. Something else');
});

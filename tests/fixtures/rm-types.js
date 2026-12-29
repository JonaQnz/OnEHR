'use strict';

/**
 * The data types of docs/rm-data-types.md, measured by tests/integration/rm-types.test.js.
 * `enter` is what the field of the form holds, `stored` what the CDR returns for it.
 * support: full    entered, stored and opened again, on its own and in a contribution
 *          partial stored in a contribution only, and the form shows nothing when it is opened again
 *          none    the CDR refuses the document, nothing is stored
 */
const local = (code, value) => ({ _type: 'DV_CODED_TEXT', value, defining_code: { _type: 'CODE_PHRASE', terminology_id: { _type: 'TERMINOLOGY_ID', value: 'local' }, code_string: code } });
const plain = (type, value) => ({ enter: value, stored: { _type: type, value } });
const rm = (type, more) => ({ type: 'rm', rm: type, ...more });
const mg = (magnitude) => ({ _type: 'DV_QUANTITY', units: 'mg', magnitude });
const range = {
  enter: { lower: { magnitude: 5, unit: 'mg' }, upper: { magnitude: 10, unit: 'mg' } },
  stored: { _type: 'DV_INTERVAL', lower: mg(5), upper: mg(10), lower_unbounded: false, upper_unbounded: false, lower_included: true, upper_included: true },
};

const TYPES = [
  { id: 'text', name: 'DV_TEXT', widget: 'input-text', model: { type: 'text' }, ...plain('DV_TEXT', 'Freitext mit Umlauten: äöüß') },
  { id: 'coded', name: 'DV_CODED_TEXT', widget: 'input-select', model: { type: 'coded', options: { at0010: 'Links', at0011: 'Rechts' } }, enter: 'at0011', stored: local('at0011', 'Rechts') },
  { id: 'ordinal', name: 'DV_ORDINAL', widget: 'input-select', model: { type: 'ordinal', options: [[0, 'at0010', 'Kein'], [1, 'at0011', 'Leicht'], [2, 'at0012', 'Stark']] }, enter: 'at0012', stored: { _type: 'DV_ORDINAL', value: 2, symbol: local('at0012', 'Stark') } },
  { id: 'quantity', name: 'DV_QUANTITY', widget: 'input-quantity', model: { type: 'quantity', unit: 'kg', min: 0, max: 300, precision: 1 }, enter: { magnitude: 72.5, unit: 'kg' }, stored: { _type: 'DV_QUANTITY', units: 'kg', magnitude: 72.5 } },
  { id: 'count', name: 'DV_COUNT', widget: 'input-number', model: { type: 'count' }, enter: 7, stored: { _type: 'DV_COUNT', magnitude: 7 } },
  { id: 'proportion', name: 'DV_PROPORTION', widget: 'input-proportion', model: { type: 'percent' }, enter: { numerator: 95 }, stored: { _type: 'DV_PROPORTION', numerator: 95, denominator: 100, type: 2 }, reopened: { numerator: 95, denominator: 100 } },
  { id: 'boolean', name: 'DV_BOOLEAN', widget: 'input-select', model: { type: 'boolean' }, enter: 'false', stored: { _type: 'DV_BOOLEAN', value: false } },
  { id: 'date', name: 'DV_DATE', widget: 'input-date', model: rm('DV_DATE'), ...plain('DV_DATE', '2026-03-01') },
  { id: 'date_time', name: 'DV_DATE_TIME', widget: 'input-date-time', model: { type: 'date' }, ...plain('DV_DATE_TIME', '2026-03-01T10:15:00') },
  { id: 'time', name: 'DV_TIME', widget: 'input-time', model: rm('DV_TIME'), ...plain('DV_TIME', '10:15:00') },
  { id: 'duration', name: 'DV_DURATION', widget: 'input-duration', model: rm('DV_DURATION'), ...plain('DV_DURATION', 'P3DT4H') },
  { id: 'identifier', name: 'DV_IDENTIFIER', widget: 'input-identifier', model: rm('DV_IDENTIFIER'), enter: { id: '4711', issuer: 'Labor', assigner: 'Klinik', type: 'Auftrag' }, stored: { _type: 'DV_IDENTIFIER', id: '4711', issuer: 'Labor', assigner: 'Klinik', type: 'Auftrag' } },
  { id: 'uri', name: 'DV_URI', widget: 'input-uri', model: rm('DV_URI'), ...plain('DV_URI', 'https://example.org/befund/1') },
  { id: 'ehr_uri', name: 'DV_EHR_URI', widget: 'input-text', model: rm('DV_EHR_URI'), ...plain('DV_EHR_URI', 'ehr:/compositions/1') },
  { id: 'parsable', name: 'DV_PARSABLE', widget: 'input-text', model: rm('DV_PARSABLE'), enter: 'Zeile 1', stored: { _type: 'DV_PARSABLE', value: 'Zeile 1', formalism: 'text/plain' } },
  { id: 'interval_quantity_limits', name: 'DV_INTERVAL<DV_QUANTITY>', widget: 'input-interval', model: rm('DV_INTERVAL<DV_QUANTITY>', { limits: { type: 'quantity', unit: 'mg', min: 0, max: 1000, precision: 0 } }), ...range },
  { id: 'interval_quantity', name: 'DV_INTERVAL<DV_QUANTITY> without limits in the template', support: 'partial', widget: 'input-interval', model: rm('DV_INTERVAL<DV_QUANTITY>'), ...range },
  { id: 'interval_count', name: 'DV_INTERVAL<DV_COUNT>', support: 'none', widget: 'input-text', model: rm('DV_INTERVAL<DV_COUNT>'), enter: '1-3' },
  { id: 'interval_date_time', name: 'DV_INTERVAL<DV_DATE_TIME>', support: 'none', widget: 'input-text', model: rm('DV_INTERVAL<DV_DATE_TIME>'), enter: '2026-03-01/2026-03-02' },
  { id: 'scale', name: 'DV_SCALE', support: 'none', widget: 'input-text', model: rm('DV_SCALE'), enter: '1.5' },
  { id: 'multimedia', name: 'DV_MULTIMEDIA', support: 'none', widget: 'input-text', model: rm('DV_MULTIMEDIA'), enter: 'bild.png' },
].map((type) => ({ support: 'full', ...type }));

module.exports = { TYPES };

const assert = require('node:assert/strict');
const test = require('node:test');
const { applyFormChanges, buildCanonicalComposition, fromOpenEhrFlatComposition, RuntimeValueError, toOpenEhrFlatComposition, withNameCodes } = require('../dist');
const { flatten } = require('./support/templateForm');
// Any number of measurements and orders, as in the published archetypes.
// EHRbase made this WebTemplate from the OPT next to it.
const template = require('./fixtures/test_messreihe.v1.webtemplate.json');

const { tree } = template;
const nodeAt = (place) => place.split('/').reduce((node, id) => node.children.find((child) => child.id === id), tree);
const bindingOf = (place) => ({ path: nodeAt(place).aqlPath, flatPath: `${tree.id}/${place}`, rmType: nodeAt(place).rmType });
const field = (id, place, extra = {}) => ({ id, label: id, type: 'input-text', binding: bindingOf(place), ...extra });
const group = (id, place, ...children) => ({ id, label: id, type: 'container', repeatable: true, repeatMax: -1, binding: bindingOf(place), children });
const form = (...children) => ({
  id: 'form', name: 'Form', version: '1.0.0', locales: {}, bindings: {},
  sourceTemplates: [{ alias: 'doc', id: template.templateId, version: '1.0.0', type: 'openEhrWebTemplate' }],
  layout: { type: 'form', children },
});

const systolisch = field('systolisch', 'blutdruck/messung/systolisch');
const diastolisch = field('diastolisch', 'blutdruck/messung/diastolisch');
const beurteilung = field('beurteilung', 'blutdruck/messung/beurteilung');
const zeit = field('zeit', 'blutdruck/messung/time');
const position = field('position', 'blutdruck/messung/position', { options: [{ value: 'at1000', text: 'Stehend' }, { value: 'at1001', text: 'Sitzend' }, { value: 'at1003', text: 'Liegend' }] });
const messungen = (...children) => group('messungen', 'blutdruck/messung', ...children);
const messort = field('messort', 'blutdruck/messort');
const mittel = field('mittel', 'blutdruck/a24-stunden-mittel/systolisch');
const dauer = field('dauer', 'blutdruck/a24-stunden-mittel/width');
const funktion = field('funktion', 'blutdruck/a24-stunden-mittel/math_function', { options: [{ value: '146', text: 'mean' }] });
const befunde = group('befunde', 'laborbefund/befund',
  field('untersuchung', 'laborbefund/befund/untersuchung'),
  group('analyte', 'laborbefund/befund/analyt', field('bezeichnung', 'laborbefund/befund/analyt/bezeichnung'), field('ergebnis', 'laborbefund/befund/analyt/ergebnis/text_value')));
const verordnungen = group('verordnungen', 'medikationsverordnung/verordnung',
  field('arzneimittel', 'medikationsverordnung/verordnung/arzneimittel'),
  group('dosierungen', 'medikationsverordnung/verordnung/dosierung', field('menge', 'medikationsverordnung/verordnung/dosierung/menge'), field('zeitpunkt', 'medikationsverordnung/verordnung/dosierung/zeitpunkt')));
const auftragsnummer = field('auftragsnummer', 'medikationsverordnung/auftragsnummer');

const TIME = '2026-01-01T10:00:00Z';
const mmHg = (magnitude) => ({ magnitude, unit: 'mm[Hg]' });
const build = (definition, values) => buildCanonicalComposition(definition, values, tree, { time: TIME, composerName: 'Andere' });
const clone = (value) => JSON.parse(JSON.stringify(value));

/** What a structure says, nested the way it is. */
const says = (items = []) => items.map((item) => (item._type === 'ELEMENT' ? item.value.magnitude ?? item.value.value : says(item.items)));
/** The time of every event and what it says. */
const measured = ({ content: [entry] }) => entry.data.events.map(({ time, data, state }) => [time.value, ...says(data.items), ...says(state?.items)]);
const ordered = ({ content: [entry] }) => entry.activities.map(({ description }) => says(description.items));

/** Opens a stored document in a form, changes what it shows and saves it. */
function edit(definition, original, change) {
  const flat = flatten(original, tree);
  const values = fromOpenEhrFlatComposition(definition, flat, tree);
  return applyFormChanges(definition, original, flat, change(clone(values)) ?? values, tree, { composerName: 'Ich' });
}

test('every row of a measurement becomes an event with its own time and circumstances', () => {
  const composition = build(form(messungen(zeit, systolisch, position)), {
    messungen: [
      { zeit: '2026-01-01T09:30:00Z', systolisch: mmHg(120), position: 'at1001' },
      { systolisch: mmHg(130) },
      { zeit: '2026-01-01T08:00:00Z', systolisch: mmHg(140), position: 'at1003' },
    ],
  });
  assert.deepEqual(measured(composition), [['2026-01-01T09:30:00Z', 120, 'Sitzend'], [TIME, 130], ['2026-01-01T08:00:00Z', 140, 'Liegend']]);
  const { origin, events } = composition.content[0].data;
  assert.equal(origin.value, '2026-01-01T08:00:00Z', 'the history starts with its earliest event');
  assert.deepEqual(events.map(({ _type, archetype_node_id, state }) => [_type, archetype_node_id, state?.archetype_node_id]), [['POINT_EVENT', 'at0006', 'at0007'], ['POINT_EVENT', 'at0006', undefined], ['POINT_EVENT', 'at0006', 'at0007']]);
});

test('a field outside the group belongs to the first measurement', () => {
  assert.deepEqual(measured(build(form(messungen(systolisch), beurteilung), { messungen: [{ systolisch: mmHg(120) }, { systolisch: mmHg(130) }], beurteilung: 'ruhig' })), [[TIME, 120, 'ruhig'], [TIME, 130]]);
});

test('an interval keeps its width and its function, beside other measurements', () => {
  const { events } = build(form(messungen(systolisch), mittel, dauer, funktion), { messungen: [{ systolisch: mmHg(120) }], mittel: mmHg(125), dauer: 'PT24H', funktion: '146' }).content[0].data;
  assert.deepEqual(events.map(({ _type, archetype_node_id }) => [_type, archetype_node_id]), [['POINT_EVENT', 'at0006'], ['INTERVAL_EVENT', 'at1042']]);
  assert.deepEqual(events[1].width, { _type: 'DV_DURATION', value: 'PT24H' });
  assert.deepEqual(events[1].math_function, { _type: 'DV_CODED_TEXT', value: 'mean', defining_code: { _type: 'CODE_PHRASE', terminology_id: { _type: 'TERMINOLOGY_ID', value: 'openehr' }, code_string: '146' } });
});

test('an entry that states only its protocol has one empty event', () => {
  const [entry] = build(form(messungen(systolisch), messort), { messort: 'Oberarm' }).content;
  assert.deepEqual(says(entry.protocol.items), ['Oberarm']);
  assert.deepEqual(entry.data.events.map(({ _type, archetype_node_id, data }) => [_type, archetype_node_id, data.items]), [['POINT_EVENT', 'at0006', []]]);
});

test('rows inside a row stay with it', () => {
  const values = {
    befunde: [
      { untersuchung: 'Blutbild', analyte: [{ bezeichnung: 'Hb', ergebnis: '14' }, { bezeichnung: 'Leukozyten', ergebnis: '7' }] },
      { untersuchung: 'Niere', analyte: [{ bezeichnung: 'Kreatinin', ergebnis: '0,9' }] },
    ],
  };
  assert.deepEqual(measured(build(form(befunde), values)), [[TIME, 'Blutbild', ['Hb', '14'], ['Leukozyten', '7']], [TIME, 'Niere', ['Kreatinin', '0,9']]]);
});

test('every row of an order becomes an activity with its own dosages', () => {
  const composition = build(form(verordnungen, auftragsnummer), {
    verordnungen: [{ arzneimittel: 'A', dosierungen: [{ menge: 1, zeitpunkt: 'morgens' }, { menge: 2, zeitpunkt: 'abends' }] }, { arzneimittel: 'B' }],
    auftragsnummer: '4711',
  });
  assert.deepEqual(ordered(composition), [['A', [1, 'morgens'], [2, 'abends']], ['B']]);
  assert.deepEqual(composition.content[0].activities.map(({ archetype_node_id, action_archetype_id, timing }) => [archetype_node_id, action_archetype_id, timing.value]), [['at0001', '/.*/', 'R1'], ['at0001', '/.*/', 'R1']]);
  assert.deepEqual(says(composition.content[0].protocol.items), ['4711']);
});

test('a text for machines is stored with its notation, on both ways', () => {
  // As the directions of test_MedicationRequest. EHRbase refuses one without a
  // notation and knows that of the timing itself.
  const directions = { aqlPath: nodeAt('medikationsverordnung/verordnung/arzneimittel').aqlPath, rmType: 'DV_PARSABLE' };
  const parsable = JSON.parse(JSON.stringify(tree), (_, node) => (node?.aqlPath === directions.aqlPath ? { ...node, ...directions } : node));
  const anweisung = field('anweisung', 'medikationsverordnung/verordnung/arzneimittel');
  anweisung.binding.rmType = 'DV_PARSABLE';
  const definition = form(group('verordnungen', 'medikationsverordnung/verordnung', anweisung, field('takt', 'medikationsverordnung/verordnung/timing')));
  const values = { verordnungen: [{ anweisung: '1-0-1', takt: 'R2/PT12H' }] };

  const [{ description, timing }] = buildCanonicalComposition(definition, values, parsable, { time: TIME }).content[0].activities;
  assert.deepEqual(description.items[0].value, { _type: 'DV_PARSABLE', value: '1-0-1', formalism: 'text/plain' });
  assert.deepEqual(timing, { _type: 'DV_PARSABLE', value: 'R2/PT12H', formalism: 'timing' });

  const order = `${tree.id}/medikationsverordnung/verordnung:0`;
  const flat = toOpenEhrFlatComposition(definition, values, { time: TIME }, parsable);
  assert.deepEqual(Object.fromEntries(Object.entries(flat).filter(([key]) => key.startsWith(order))), {
    [`${order}/arzneimittel`]: '1-0-1', [`${order}/arzneimittel|formalism`]: 'text/plain', [`${order}/timing`]: 'R2/PT12H',
  });
  assert.deepEqual(clone(fromOpenEhrFlatComposition(definition, { ...flat, [`${order}/timing|formalism`]: 'timing' }, parsable)), values);
});

test('an answer without a place is refused by its name instead of being left out', () => {
  const single = group('mittelwerte', 'blutdruck/a24-stunden-mittel', mittel, dauer);
  const row = { mittel: mmHg(125), dauer: 'PT24H' };
  assert.throws(() => build(form(single), { mittelwerte: [row, row] }), (error) => error instanceof RuntimeValueError && /„mittel“ \(Eintrag 2\).*nur einen Eintrag/.test(error.message));
  // Two fields for one place are fine as long as they say the same.
  const again = { ...messort, id: 'nochmal', label: 'nochmal' };
  assert.deepEqual(says(build(form(messort, again), { messort: 'Arm', nochmal: 'Arm' }).content[0].protocol.items), ['Arm']);
  assert.throws(() => build(form(messort, again), { messort: 'Arm', nochmal: 'Bein' }), { message: /„messort“ und „nochmal“ gehören an dieselbe Stelle/ });
  // One of them outside the group stands for its first row.
  const outside = { ...systolisch, id: 'nochmal', label: 'nochmal' };
  assert.throws(() => build(form(messungen(systolisch), outside), { messungen: [{ systolisch: mmHg(120) }], nochmal: mmHg(130) }), { message: /„nochmal“ und „systolisch“ \(Eintrag 1\) gehören an dieselbe Stelle/ });
  const gone = { ...messort, binding: { ...messort.binding, path: messort.binding.path.replace('at0014', 'at9999'), flatPath: `${tree.id}/blutdruck/weg` } };
  assert.throws(() => build(form(gone), { messort: 'Arm' }), { message: /„messort“ kann nicht gespeichert werden.*keinen passenden Platz/ });
  assert.doesNotThrow(() => build(form(gone), { messort: '' }), 'a blank field is not missed');
});

test('a name that is a term of the archetype is stored with its code', () => {
  const rhythm = field('rhythmus', 'puls/messung/rhythmus');
  const named = (code, value) => ({ archetype_node_id: 'at1023', name: { _type: 'DV_CODED_TEXT', value, defining_code: { code_string: code } } });
  const example = { content: [{ archetype_node_id: 'openEHR-EHR-OBSERVATION.pulse.v2', data: { events: [{ data: { items: [named('at1057', 'Klinische Beurteilung'), named('at1058', 'Rhythmus')] } }] } }] };
  const composition = buildCanonicalComposition(form(rhythm), { rhythmus: 'regelmäßig' }, withNameCodes(tree, example), { time: TIME });
  const [element] = composition.content[0].data.events[0].data.items;
  assert.equal(element.archetype_node_id, 'at1023');
  assert.deepEqual(element.name, { _type: 'DV_CODED_TEXT', value: 'Rhythmus', defining_code: { _type: 'CODE_PHRASE', terminology_id: { _type: 'TERMINOLOGY_ID', value: 'local' }, code_string: 'at1058' } });
});

const series = form(messungen(systolisch, diastolisch));
/** Three measurements at different times, one of them with a position. */
const stored = () => build(form(messungen(zeit, systolisch, diastolisch, position), messort), {
  messort: 'Oberarm',
  messungen: [
    { zeit: '2026-01-01T07:00:00Z', systolisch: mmHg(120), diastolisch: mmHg(80) },
    { zeit: '2026-01-01T08:00:00Z', systolisch: mmHg(130), diastolisch: mmHg(85), position: 'at1003' },
    { zeit: '2026-01-01T09:00:00Z', systolisch: mmHg(140), diastolisch: mmHg(90) },
  ],
});

test('changing one measurement leaves everything else as it was', () => {
  const original = stored();
  const next = edit(series, original, (values) => { values.messungen[1].systolisch = mmHg(135); return values; });
  const expected = clone(original);
  expected.content[0].data.events[1].data.items[0].value.magnitude = 135;
  assert.deepEqual({ ...next, composer: null }, { ...expected, composer: null });
});

test('a measurement can be added and removed, the others keep their time', () => {
  const [first, second, third] = measured(stored());
  const added = edit(series, stored(), (values) => ({ messungen: [...values.messungen, { systolisch: mmHg(150), diastolisch: mmHg(95) }] }));
  assert.deepEqual(measured(added), [first, second, third, [TIME, 150, 95]]);
  assert.deepEqual(measured(edit(series, stored(), ({ messungen: [, ...rest] }) => ({ messungen: rest }))), [second, third]);
  assert.deepEqual(measured(edit(series, stored(), ({ messungen: [one, two] }) => ({ messungen: [one, two] }))), [first, second]);
});

test('a measurement with something the form does not show cannot be removed, only changed', () => {
  const without = ({ messungen: [one, , three] }) => ({ messungen: [one, three] });
  assert.throws(() => edit(series, stored(), without), { problem: 'hidden' });
  assert.equal(measured(edit(series, stored(), (values) => { values.messungen[1].diastolisch = mmHg(70); return values; }))[1].join(), '2026-01-01T08:00:00Z,130,70,Liegend');
  // Whether this is the second one, or another in its place, nobody can tell.
  assert.throws(() => edit(series, stored(), (values) => { values.messungen[1] = { systolisch: mmHg(99), diastolisch: mmHg(55) }; return values; }), { problem: 'hidden' });
  const complete = form(messungen(systolisch, diastolisch, position));
  const [first, , third] = measured(stored());
  assert.deepEqual(measured(edit(complete, stored(), without)), [first, third]);
});

test('of two equal measurements at different times nobody can tell which one was removed', () => {
  const twice = () => build(form(messungen(zeit, systolisch)), { messungen: ['07', '08'].map((hour) => ({ zeit: `2026-01-01T${hour}:00:00Z`, systolisch: mmHg(120) })) });
  const last = ({ messungen: [, second] }) => ({ messungen: [second] });
  assert.throws(() => edit(form(messungen(systolisch)), twice(), last), { problem: 'hidden' });
  // The time tells them apart as soon as the form shows it.
  assert.deepEqual(measured(edit(form(messungen(zeit, systolisch)), twice(), last)), [['2026-01-01T08:00:00Z', 120]]);
});

test('a cleared measurement goes, the last one leaves an empty event', () => {
  const values = { messungen: [{ systolisch: mmHg(120) }, { systolisch: mmHg(130) }], messort: 'Oberarm' };
  const definition = form(messungen(systolisch), messort);
  const clear = (...rows) => ({ messungen, ...rest }) => ({ ...rest, messungen: messungen.map((row, index) => (rows.includes(index) ? {} : row)) });
  assert.deepEqual(measured(edit(definition, build(definition, values), clear(0))), [[TIME, 130]]);
  const emptied = edit(definition, build(definition, values), clear(0, 1));
  assert.deepEqual(measured(emptied), [[TIME]]);
  assert.deepEqual(says(emptied.content[0].protocol.items), ['Oberarm']);
  // The first measurement takes the place of the empty event.
  assert.deepEqual(measured(edit(definition, emptied, (loaded) => ({ ...loaded, messungen: [{ systolisch: mmHg(99) }] }))), [[TIME, 99]]);
  // Without anything left to say the entry goes as well.
  const alone = build(form(messungen(systolisch), auftragsnummer), { messungen: [{ systolisch: mmHg(120) }], auftragsnummer: '1' });
  assert.deepEqual(edit(form(messungen(systolisch)), alone, () => ({ messungen: [] })).content.map(({ _type }) => _type), ['INSTRUCTION']);
});

test('a circumstance can be added, changed and removed', () => {
  const definition = form(messungen(systolisch, position));
  const at = (row, value) => (values) => { values.messungen[row].position = value; return values; };
  const states = (composition) => measured(composition).map(([, ...rest]) => rest);
  const original = () => build(definition, { messungen: [{ systolisch: mmHg(120) }, { systolisch: mmHg(130), position: 'at1003' }] });
  assert.deepEqual(states(edit(definition, original(), at(0, 'at1001'))), [[120, 'Sitzend'], [130, 'Liegend']]);
  assert.deepEqual(states(edit(definition, original(), at(1, 'at1000'))), [[120], [130, 'Stehend']]);
  assert.deepEqual(states(edit(definition, original(), at(1, undefined))), [[120], [130]]);
});

test('the time of a measurement can be changed, and the history starts with the earliest', () => {
  const definition = form(messungen(zeit, systolisch));
  const move = (row, time) => (values) => { values.messungen[row].zeit = time; return values; };
  const times = ({ content: [{ data }] }) => [data.origin.value, ...data.events.map(({ time }) => time.value)];
  assert.deepEqual(times(edit(definition, stored(), move(2, '2026-01-01T06:00:00Z'))), ['2026-01-01T06:00:00Z', '2026-01-01T07:00:00Z', '2026-01-01T08:00:00Z', '2026-01-01T06:00:00Z']);
  assert.deepEqual(times(edit(definition, stored(), move(0, '2026-01-01T07:30:00Z'))), ['2026-01-01T07:30:00Z', '2026-01-01T07:30:00Z', '2026-01-01T08:00:00Z', '2026-01-01T09:00:00Z']);
  // A start other than the first measurement was chosen on purpose.
  const planned = stored();
  planned.content[0].data.origin.value = '2026-01-01T00:00:00Z';
  assert.equal(times(edit(definition, planned, move(0, '2026-01-01T07:30:00Z')))[0], '2026-01-01T00:00:00Z');
  assert.equal(times(edit(definition, planned, move(0, '2025-12-31T07:30:00Z')))[0], '2025-12-31T07:30:00Z');
});

test('an interval can be added to other measurements, changed and removed', () => {
  const definition = form(mittel, dauer, funktion);
  const kinds = ({ content: [{ data }] }) => data.events.map(({ _type, width, data: { items } }) => [_type, ...says(items), ...(width ? [width.value] : [])]);
  const points = [['POINT_EVENT', 120, 80], ['POINT_EVENT', 130, 85], ['POINT_EVENT', 140, 90]];
  const added = edit(definition, stored(), () => ({ mittel: mmHg(125), dauer: 'PT24H', funktion: '146' }));
  assert.deepEqual(kinds(added), [...points, ['INTERVAL_EVENT', 125, 'PT24H']]);
  const changed = edit(definition, added, (values) => ({ ...values, dauer: 'PT48H' }));
  assert.deepEqual(kinds(changed), [...points, ['INTERVAL_EVENT', 125, 'PT48H']]);
  assert.deepEqual(kinds(edit(definition, changed, () => ({}))), points);
});

test('orders can be changed, added and removed together with their dosages', () => {
  const definition = form(verordnungen);
  const original = () => build(form(verordnungen, auftragsnummer), {
    verordnungen: [{ arzneimittel: 'A', dosierungen: [{ menge: 1, zeitpunkt: 'morgens' }, { menge: 2, zeitpunkt: 'abends' }] }, { arzneimittel: 'B', dosierungen: [{ menge: 3 }] }],
    auftragsnummer: '4711',
  });
  const change = (alter) => { const next = edit(definition, original(), (values) => { alter(values.verordnungen); return values; }); assert.deepEqual(says(next.content[0].protocol.items), ['4711']); return next; };
  assert.deepEqual(ordered(change((rows) => { rows[0].dosierungen[1].menge = 4; })), [['A', [1, 'morgens'], [4, 'abends']], ['B', [3]]]);
  assert.deepEqual(ordered(change((rows) => { rows[1].dosierungen.push({ menge: 5, zeitpunkt: 'mittags' }); })), [['A', [1, 'morgens'], [2, 'abends']], ['B', [3], [5, 'mittags']]]);
  assert.deepEqual(ordered(change((rows) => { rows.push({ arzneimittel: 'C', dosierungen: [{ menge: 6 }] }); })), [['A', [1, 'morgens'], [2, 'abends']], ['B', [3]], ['C', [6]]]);
  assert.deepEqual(ordered(change((rows) => { rows.shift(); })), [['B', [3]]]);
  assert.equal(change((rows) => { rows.length = 0; }).content[0].activities, undefined, 'an INSTRUCTION can do without');
});

test('blank rows inside a new row are left out', () => {
  const definition = form(befunde);
  const original = build(definition, { befunde: [{ untersuchung: 'Niere', analyte: [{ bezeichnung: 'Kreatinin' }] }] });
  const next = edit(definition, original, ({ befunde: rows }) => ({ befunde: [...rows, { untersuchung: 'Blutbild', analyte: [{ bezeichnung: '', ergebnis: '' }, { bezeichnung: 'Hb' }] }] }));
  assert.deepEqual(measured(next), [[TIME, 'Niere', ['Kreatinin']], [TIME, 'Blutbild', ['Hb']]]);
});

test('the first order joins an entry that has none yet', () => {
  const definition = form(verordnungen, auftragsnummer);
  const next = edit(definition, build(definition, { auftragsnummer: '4711' }), (values) => ({ ...values, verordnungen: [{ arzneimittel: 'A' }] }));
  assert.deepEqual(ordered(next), [['A']]);
  assert.deepEqual(says(next.content[0].protocol.items), ['4711']);
});

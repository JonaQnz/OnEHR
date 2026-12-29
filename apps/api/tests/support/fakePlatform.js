const axios = require('axios');
const { AxiosError } = require('axios');
const { Prisma } = require('@prisma/client');
const prisma = require('../../dist/db/prisma').default;
const config = require('../../dist/services/configService');
const connections = require('../../dist/services/ehrbaseConnectionPlugins');
const { pluginRegistry } = require('../../dist/plugins/pluginRegistry');

const TEMPLATE_ID = 'demo_problem.v1';
const text = (id, name, extra = {}) => ({ id, name, rmType: 'DV_TEXT', nodeId: 'at0002', min: 0, max: 1, aqlPath: `/content[openEHR-EHR-EVALUATION.problem.v1]/data[at0001]/items[${id}]/value`, inputs: [{ type: 'TEXT' }], ...extra });
const webTemplate = {
  templateId: TEMPLATE_ID, version: '2.3', defaultLanguage: 'de', languages: ['de'],
  tree: {
    id: TEMPLATE_ID, name: 'Problem', rmType: 'COMPOSITION', nodeId: 'openEHR-EHR-COMPOSITION.report.v1', min: 1, max: 1, aqlPath: '',
    children: [{
      id: 'problem', name: 'Problem', rmType: 'EVALUATION', nodeId: 'openEHR-EHR-EVALUATION.problem.v1', min: 0, max: 1, aqlPath: '/content[openEHR-EHR-EVALUATION.problem.v1]',
      children: [
        text('title', 'Bezeichnung', { min: 1 }),
        text('comment', 'Kommentar'),
        text('status', 'Status', { rmType: 'DV_CODED_TEXT', inputs: [{ suffix: 'code', type: 'CODED_TEXT', list: [{ value: 'at1', label: 'Aktiv' }, { value: 'at2', label: 'Inaktiv' }], terminology: 'local' }] }),
        ...['date_time_value', 'text_value'].map((id) => text(`since/${id}`, 'Seit', { id, aqlPath: '/content[openEHR-EHR-EVALUATION.problem.v1]/data[at0001]/items[since]/value', rmType: id === 'text_value' ? 'DV_TEXT' : 'DV_DATE_TIME', inputs: [{ type: id === 'text_value' ? 'TEXT' : 'DATETIME' }] })),
      ],
    }],
  },
};
const path = (id) => `${TEMPLATE_ID}/problem/${id}`;

/** The FHIR side of the demo system: title and status arrive, everything else is lost. */
const convert = (document, id) => ({
  resourceType: 'Condition', id,
  code: { text: document[path('title')] },
  ...(document[`${path('status')}|code`] ? { clinicalStatus: { coding: [{ code: document[`${path('status')}|code`] === 'at1' ? 'active' : 'inactive' }] } } : {}),
});

const matches = (row, where = {}) => Object.entries(where).every(([key, wanted]) => {
  if (wanted === undefined) return true;
  if (wanted === null || typeof wanted !== 'object' || wanted instanceof Date) return row[key] === wanted;
  return (!('not' in wanted) || row[key] !== wanted.not) && (!('lt' in wanted) || row[key] < wanted.lt) && (!('in' in wanted) || wanted.in.includes(row[key]));
});

/** Prisma's models are proxies, which t.mock.method cannot look into. */
function replace(t, model, actions) {
  for (const [action, implementation] of Object.entries(actions)) {
    const original = model[action];
    model[action] = implementation;
    t.after(() => { model[action] = original; });
  }
}

/** Just enough of a Prisma model to keep rows in memory. */
function fakeModel(t, name, { unique = [], defaults = () => ({}) } = {}) {
  const rows = [];
  const put = (row, data) => Object.assign(row, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)), { updatedAt: data.updatedAt ?? new Date() });
  const pick = ({ where, orderBy, take, skip = 0 } = {}) => {
    const found = rows.filter((row) => matches(row, where));
    const [[key, direction] = []] = Object.entries([orderBy ?? {}].flat()[0]);
    if (key) found.sort((a, b) => (a[key] < b[key] ? -1 : 1) * (direction === 'desc' ? -1 : 1));
    return found.slice(skip, take ? skip + take : undefined).map((row) => ({ ...row }));
  };
  replace(t, prisma[name], {
    create: async ({ data }) => {
      if (unique.some((key) => data[key] && rows.some((row) => row[key] === data[key]))) throw new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' });
      const row = put(defaults(rows.length), data);
      rows.push(row);
      return { ...row };
    },
    update: async ({ where, data }) => ({ ...put(rows.find((row) => matches(row, where)), data) }),
    updateMany: async ({ where, data }) => { const found = rows.filter((row) => matches(row, where)); found.forEach((row) => put(row, data)); return { count: found.length }; },
    findUnique: async ({ where }) => pick({ where })[0] ?? null,
    findFirst: async (query) => pick(query)[0] ?? null,
    findMany: async (query) => pick(query),
    deleteMany: async ({ where }) => { const found = rows.filter((row) => matches(row, where)); found.forEach((row) => rows.splice(rows.indexOf(row), 1)); return { count: found.length }; },
  });
  return rows;
}

const failure = (status, data = {}) => new AxiosError('failed', 'ERR_BAD_REQUEST', { url: 'https://ehr.invalid/x' }, {}, { status, data, headers: {}, config: {}, statusText: '' });

/**
 * A connected system in memory: EHRbase, its FHIR side and its list of mappings.
 * `connection` can be changed while a test runs, as someone in the settings could.
 */
function installFakePlatform(t, { connection = {}, mappings, save = () => undefined, converts = () => true } = {}) {
  const system = { id: 'demo', name: 'Demo', url: 'https://ehr.invalid', fhirBaseUrl: 'https://fhir.invalid', authPlugin: 'demo-platform', systemPurpose: 'test', ...connection };
  const documents = new Map();
  const written = [];
  const patients = [];
  t.mock.method(config, 'getActiveEhrbaseConnection', () => ({ ...system }));
  t.mock.method(config, 'getConfig', () => ({ ehrbaseConnections: [{ ...system }], userAuthMode: 'local' }));
  t.mock.method(connections, 'getEhrbaseRequestConfig', async (used) => ({ ehrbaseUrl: (used ?? system).url, headers: {} }));
  const lookup = pluginRegistry.getConnectionAuthProvider;
  t.mock.method(pluginRegistry, 'getConnectionAuthProvider', (id) => (id === 'demo-platform' ? {
    id, displayName: 'Demo', createRequestConfig: async () => ({ headers: {} }),
    listMappings: async () => mappings ?? [{ id: 'm1', name: 'Problem', version: '4', active: true, source: { protocol: 'FHIR', type: 'Condition' }, target: { protocol: 'openEHR', type: 'Composition' }, templateId: TEMPLATE_ID, conditions: [] }],
    createFhirPatient: async (_connection, values) => {
      const patient = { resourceType: 'Patient', id: `p${patients.length + 1}`, name: [{ family: values.lastName, given: [values.firstName] }], identifier: [{ system: 'ehrbase://love.is.in.the.ehr', value: `ehr-${patients.length + 1}` }] };
      patients.push(patient);
      return { fhirPatientId: patient.id, ehrId: patient.identifier[0].value, resource: patient };
    },
  } : lookup.call(pluginRegistry, id)));
  t.mock.method(axios, 'get', async (url, { params } = {}) => {
    if (url.endsWith('/definition/template/adl1.4')) return { data: [{ template_id: TEMPLATE_ID }] };
    if (url.endsWith(`/definition/template/adl1.4/${TEMPLATE_ID}`)) return { data: webTemplate };
    if (url.endsWith('/fhir/R4/Patient')) return { data: { entry: patients.map((resource) => ({ resource })) } };
    if (/\/ehr\/[^/]+$/.test(url)) { if (patients.some(({ identifier }) => url.endsWith(`/${identifier[0].value}`))) return { data: {} }; throw failure(404); }
    if (url.endsWith('/fhir/R4/Condition')) {
      return { data: { entry: params._id.split(',').flatMap((id) => { const saved = documents.get(id); return saved && converts(saved.document) ? [{ resource: convert(saved.document, id) }] : []; }) } };
    }
    throw failure(404);
  });
  t.mock.method(axios, 'post', async (url, body) => {
    if (url.endsWith('/query/aql')) {
      const { ehr, template, author } = body.query_parameters;
      const own = [...documents].filter(([, saved]) => saved.ehr === ehr && [undefined, TEMPLATE_ID].includes(template) && saved.document['ctx/composer_name'].startsWith(author.slice(0, -1)));
      return { data: { columns: [{ name: 'uid' }, { name: 'author' }], rows: own.map(([id, saved]) => [`${id}::demo::1`, saved.document['ctx/composer_name']]) } };
    }
    const ehr = /\/ehr\/([^/]+)\/composition$/.exec(url)?.[1];
    if (!ehr) throw failure(404);
    const refusal = save(body, written.length);
    if (refusal) throw failure(...refusal);
    const id = `doc-${written.length + 1}`;
    written.push({ ehr, document: body });
    documents.set(id, { ehr, document: body });
    return { headers: { etag: `"${id}::demo::1"` } };
  });
  t.mock.method(axios, 'delete', async (url) => { documents.delete(decodeURIComponent(url).split('/').pop().split('::')[0]); return {}; });
  const runs = fakeModel(t, 'mappingProbeRun', {
    unique: ['activeAddress'],
    defaults: (count) => ({ id: `run-${count + 1}-aaaa`, status: 'running', step: 'patient', progress: {}, message: null, results: [], unexplained: [], sample: null, remaining: 0, leftInFhir: null, ehrId: null, startedAt: new Date(Date.now() + count), finishedAt: null }),
  });
  const testPatients = [];
  replace(t, prisma.mappingTestPatient, {
    findUnique: async ({ where }) => testPatients.find(({ address }) => address === where.address) ?? null,
    upsert: async ({ create }) => { testPatients.push(create); return create; },
  });
  const events = [];
  replace(t, prisma.auditEvent, { create: async ({ data }) => { events.push(data); return data; } });
  const forms = [];
  replace(t, prisma.form, { findMany: async () => forms });
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  return { system, documents, written, patients, runs, events, forms, path };
}

const until = async (check) => {
  for (let i = 0; i < 400; i += 1) { if (check()) return; await new Promise((done) => { setTimeout(done, 10); }); }
  throw new Error('waited in vain');
};

module.exports = { installFakePlatform, fakeModel, replace, until, webTemplate, TEMPLATE_ID, path };

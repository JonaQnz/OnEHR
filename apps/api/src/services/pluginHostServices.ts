import { t } from 'core';
import type { JsonObject, PluginHostServices, PluginPatient, PluginPatientInput, PluginRecordForm } from 'plugin-api';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import { writeAuditEvent } from './auditService';
import { getActiveEhrbaseConnection } from './configService';
import { createPatient, getPatientCreationConfiguration } from './patientService';

const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const tooLong = (value: unknown, max = 200) => typeof value === 'string' && value.trim().length > max;
const GENDERS = ['male', 'female', 'other', 'unknown'];

function validBirthDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

type PatientRow = { id: string; patientId: string; patientNamespace: string; firstName: string; lastName: string; birthDate: string | null; gender: string | null };
const publicPatient = (row: PatientRow): PluginPatient => ({
  id: row.id, patientId: row.patientId, namespace: row.patientNamespace, firstName: row.firstName, lastName: row.lastName,
  ...(row.birthDate ? { birthDate: row.birthDate } : {}), ...(row.gender ? { gender: row.gender } : {}),
});
const namespaceOf = (namespace?: string) => text(namespace) || getActiveEhrbaseConnection().subjectNamespace || 'default';
const findRow = (patientId: string, namespace: string) => prisma.patient.findUnique({ where: { patientNamespace_patientId: { patientNamespace: namespace, patientId } } });

export async function savePluginPatient(pluginId: string, input: PluginPatientInput): Promise<{ patient: PluginPatient; result: 'created' | 'updated' | 'unchanged' }> {
  const patientId = text(input.patientId, 128);
  const values = { firstName: text(input.firstName), lastName: text(input.lastName), birthDate: text(input.birthDate) || undefined, gender: text(input.gender) || undefined };
  // Cut off, two long numbers could be taken for the same patient.
  if (tooLong(input.patientId, 128)) throw new HttpError(400, t('Die Patientennummer ist länger als 128 Zeichen.'));
  if (tooLong(input.firstName) || tooLong(input.lastName)) throw new HttpError(400, t('Der Name ist länger als 200 Zeichen.'));
  if (!patientId) throw new HttpError(400, t('Die Patientennummer fehlt.'));
  if (!values.lastName) throw new HttpError(400, t('Der Nachname fehlt.'));
  if (values.birthDate && !validBirthDate(values.birthDate)) throw new HttpError(400, t('Das Geburtsdatum ist ungültig.'));
  if (values.gender && !GENDERS.includes(values.gender)) throw new HttpError(400, t('Das Geschlecht ist ungültig.'));
  const namespace = namespaceOf(input.namespace);

  const update = async (row: PatientRow) => {
    // What the other system leaves out does not erase what is known here.
    const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) => value && value !== row[key as keyof PatientRow]));
    if (!Object.keys(changes).length) return { patient: publicPatient(row), result: 'unchanged' as const };
    const updated = await prisma.patient.update({ where: { id: row.id }, data: changes });
    await writeAuditEvent({ action: 'patient.updated', resourceType: 'patient', resourceId: row.id, metadata: { source: `plugin:${pluginId}`, fields: Object.keys(changes) } });
    return { patient: publicPatient(updated), result: 'updated' as const };
  };

  const known = await findRow(patientId, namespace);
  if (known) return update(known);
  if (getPatientCreationConfiguration().mode === 'fhir') {
    throw new HttpError(409, t('Neue Patienten legt hier das angebundene System über FHIR an. Dieses Plugin kann nur bekannte Patienten aktualisieren.'));
  }
  try {
    const created = await createPatient({ patientId, patientNamespace: namespace, ...values });
    await writeAuditEvent({ action: 'patient.created', resourceType: 'patient', resourceId: created.id, metadata: { source: `plugin:${pluginId}` } });
    return { patient: publicPatient(created), result: 'created' };
  } catch (error) {
    // Someone else added the same patient in the meantime.
    const now = await findRow(patientId, namespace);
    if (now) return update(now);
    throw error;
  }
}

/** Two sessions that saved versions of one document name the same object id before "::". */
const documentKey = (row: { id: string; providerReference: string | null }) => row.providerReference?.split('::')[0] || row.id;
const documentVersion = (row: { providerReference: string | null }) => Number(row.providerReference?.split('::')[2]) || 0;

async function recordForms(): Promise<PluginRecordForm[]> {
  const counts = await prisma.formSession.groupBy({ by: ['formId'], where: { status: 'submitted' }, _count: { _all: true } });
  const forms = await prisma.form.findMany({ where: { id: { in: counts.map((entry) => entry.formId) } }, select: { id: true, parent_id: true, name: true, version: true, createdAt: true }, orderBy: { createdAt: 'desc' } });
  return forms.map((form) => ({ id: form.id, familyId: form.parent_id || form.id, name: form.name, version: form.version, count: counts.find((entry) => entry.formId === form.id)!._count._all }));
}

const MAX_RECORDS = 20_000;
const CHUNK = 500;

export function pluginHostServices(pluginId: string): PluginHostServices {
  return {
    patients: {
      find: async (patientId, namespace) => { const row = tooLong(patientId, 128) ? null : await findRow(text(patientId, 128), namespaceOf(namespace)); return row ? publicPatient(row) : undefined; },
      save: (input) => savePluginPatient(pluginId, input),
    },
    records: {
      forms: recordForms,
      definition: async (formId) => {
        const form = await prisma.form.findUnique({ where: { id: formId } });
        return form ? { ...(form.canonical_json as JsonObject), id: form.id, name: form.name, version: form.version } : undefined;
      },
      list: async ({ formIds, from, to, limit = MAX_RECORDS }, reader) => {
        const sent = await prisma.formSession.findMany({
          where: { formId: { in: [...formIds] }, status: 'submitted' },
          select: { id: true, providerReference: true, createdAt: true, updatedAt: true, lifecycleState: true }, orderBy: { updatedAt: 'asc' },
        });
        const documents = new Map<string, { id: string; createdAt: Date; updatedAt: Date; version: number; withdrawn: boolean }>();
        for (const row of sent) {
          const key = documentKey(row);
          const before = documents.get(key);
          const version = documentVersion(row);
          const withdrawn = Boolean(before?.withdrawn) || row.lifecycleState === 'deleted';
          // Later versions replace earlier ones; the document keeps the day it was first written.
          const createdAt = before && before.createdAt < row.createdAt ? before.createdAt : row.createdAt;
          documents.set(key, before && before.version > version ? { ...before, createdAt, withdrawn } : { id: row.id, createdAt, updatedAt: row.updatedAt, version, withdrawn });
        }
        const start = from ? new Date(from) : undefined;
        const end = to ? new Date(to) : undefined;
        const chosen = [...documents.values()]
          .filter((item) => !item.withdrawn && (!start || item.createdAt >= start) && (!end || item.createdAt < end))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        const wanted = chosen.slice(0, Math.max(0, Math.min(limit, MAX_RECORDS)));
        // Written before anything is handed out: no reading without a trace.
        await writeAuditEvent({ ...(reader.userId ? { actorUserId: reader.userId } : {}), action: 'records.read', resourceType: 'form', metadata: { plugin: pluginId, purpose: text(reader.purpose), formIds: [...formIds], documents: wanted.length, ...(from ? { from } : {}), ...(to ? { to } : {}) } });
        const records = [];
        for (let index = 0; index < wanted.length; index += CHUNK) {
          const part = wanted.slice(index, index + CHUNK);
          const rows = new Map((await prisma.formSession.findMany({ where: { id: { in: part.map((item) => item.id) } }, select: { id: true, formId: true, formVersion: true, patientId: true, patientNamespace: true, values: true } })).map((row) => [row.id, row]));
          for (const item of part) {
            const row = rows.get(item.id);
            if (row) records.push({
              id: row.id, formId: row.formId, formVersion: row.formVersion, patientId: row.patientId, ...(row.patientNamespace ? { patientNamespace: row.patientNamespace } : {}),
              values: (row.values || {}) as JsonObject, createdAt: item.createdAt.toISOString(), submittedAt: item.updatedAt.toISOString(),
            });
          }
        }
        return { records, more: chosen.length > wanted.length };
      },
    },
  };
}

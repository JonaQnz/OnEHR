import { t } from 'core';
import axios, { isAxiosError } from 'axios';
import type { MappingTestPatient } from '@prisma/client';
import prisma from '../db/prisma';
import { HttpError } from '../middleware/errorHandler';
import type { EhrbaseConnection } from './configService';
import { connectionAuthHost, findConnectionAuthProvider, getEhrbaseRequestConfig } from './ehrbaseConnectionPlugins';
import { EHR_LINK_IDENTIFIER_SYSTEM, fhirAddressOf, searchFhirPatients } from './fhirCdrService';
import { createEhrOnEhrbase } from './patientService';

/** An invented person. Whoever comes across the record sees by its name what it is for. */
const PERSON = { firstName: 'onEHR', lastName: 'Mapping-Test', gender: 'unknown', birthDate: '2000-01-01' };
const SUBJECT_ID = 'onehr-mapping-test';

/** The system behind a connection. Two connections to the same EHRbase share the test patient. */
export function systemAddressOf(connection: EhrbaseConnection): string {
  return connection.url.trim().replace(/\/+$/, '');
}

type Found = Pick<MappingTestPatient, 'ehrId' | 'fhirPatientId'>;

async function ehrExists(connection: EhrbaseConnection, ehrId: string): Promise<boolean> {
  const { ehrbaseUrl, headers, auth } = await getEhrbaseRequestConfig(connection);
  try {
    await axios.get(`${ehrbaseUrl}/ehr/${encodeURIComponent(ehrId)}`, { headers, auth, timeout: 20_000 });
    return true;
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return false;
    throw error;
  }
}

/** Another onEHR, or this one before its database was replaced, may have created the patient already. */
async function findInFhir(connection: EhrbaseConnection): Promise<Found | undefined> {
  const patients = await searchFhirPatients({ family: PERSON.lastName, given: PERSON.firstName }, connection);
  for (const patient of patients) {
    // The search also finds longer names that merely begin like this one.
    const exact = patient.name?.some((name) => name.family === PERSON.lastName && name.given?.length === 1 && name.given[0] === PERSON.firstName);
    const ehrId = patient.identifier?.find(({ system }) => system === EHR_LINK_IDENTIFIER_SYSTEM)?.value;
    if (exact && patient.id && ehrId) return { ehrId, fhirPatientId: patient.id };
  }
  return undefined;
}

async function create(connection: EhrbaseConnection): Promise<Found> {
  const provider = findConnectionAuthProvider(connection.authPlugin);
  if (!provider?.createFhirPatient || !fhirAddressOf(connection)) {
    return { ehrId: await createEhrOnEhrbase(connection, SUBJECT_ID, connection.subjectNamespace || 'default'), fhirPatientId: null };
  }
  const own = Object.fromEntries(Object.keys(PERSON).map((key) => [key, key]));
  const { ehrId, fhirPatientId } = await provider.createFhirPatient({ ...connection, fhirPatientMapping: own } as unknown as Parameters<NonNullable<typeof provider.createFhirPatient>>[0], PERSON, connectionAuthHost());
  if (!ehrId) throw new HttpError(502, t('Der Testpatient wurde angelegt, aber das System hat keine Akte (EHR) dazu genannt.'));
  return { ehrId, fhirPatientId };
}

/**
 * The patient that test documents are written to. There is no way to name
 * another one: whatever a caller sends, nothing is ever written for a real person.
 */
export async function ensureMappingTestPatient(connection: EhrbaseConnection): Promise<MappingTestPatient> {
  const address = systemAddressOf(connection);
  const known = await prisma.mappingTestPatient.findUnique({ where: { address } });
  if (known && await ehrExists(connection, known.ehrId)) return known;
  const patient = (fhirAddressOf(connection) ? await findInFhir(connection) : undefined) ?? await create(connection);
  return prisma.mappingTestPatient.upsert({ where: { address }, create: { address, ...patient }, update: patient });
}

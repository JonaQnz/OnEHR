import type { ConnectionAuthConnection } from 'plugin-api';

function text(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  // A coded or free-text field can arrive as a plain string or as a
  // {value|text|code} object, depending on the widget.
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return text(record.value) ?? text(record.text) ?? text(record.code);
  }
  return undefined;
}

// FHIR wants male/female/other/unknown; a German free-text field may hold anything.
const GENDER_MAP: Record<string, string> = {
  männlich: 'male', mann: 'male', male: 'male', m: 'male',
  weiblich: 'female', frau: 'female', female: 'female', w: 'female', f: 'female',
  divers: 'other', other: 'other', o: 'other',
  unbekannt: 'unknown', unknown: 'unknown',
};

function normalizeGender(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return GENDER_MAP[value.trim().toLowerCase()] || value;
}

const INSURANCE_TYPE_SYSTEMS: Record<string, string> = {
  PKV: 'http://fhir.de/sid/pkv/kvid-10',
  GKV: 'http://fhir.de/sid/gkv/kvid-10',
};

export interface IsikPatientBuildResult { firstName: string; resource: Record<string, unknown>; }

/**
 * Maps a Person form's values, through the connection's field mapping, to an
 * ISiKPatient resource. No I/O. The shape (name._family, address._line
 * ISO-21090 extensions, identifier type coding) matches what the HIP FHIR
 * connector accepts.
 */
export function buildIsikPatientResource(connection: ConnectionAuthConnection, values: Record<string, unknown>): IsikPatientBuildResult {
  const mapping = (connection.fhirPatientMapping as Record<string, string> | undefined) || {};
  const get = (key: string): string | undefined => {
    const fieldName = mapping[key];
    return fieldName ? text(values[fieldName]) : undefined;
  };

  const firstName = get('firstName') || '';
  const lastName = get('lastName');
  const insuranceNumber = get('insuranceNumber');
  const insuranceType = get('insuranceType');
  const gender = normalizeGender(get('gender'));
  const birthDate = get('birthDate');
  const street = get('street');
  const houseNumber = get('houseNumber');
  const city = get('city');
  const postalCode = get('postalCode');
  const country = get('country');

  const identifier: Record<string, unknown>[] = [];
  if (insuranceNumber) {
    const typeCode = insuranceType ? insuranceType.toUpperCase() : 'GKV';
    identifier.push({
      type: { coding: [{ system: 'http://fhir.de/CodeSystem/identifier-type-de-basis', code: typeCode }] },
      system: INSURANCE_TYPE_SYSTEMS[typeCode] || INSURANCE_TYPE_SYSTEMS.GKV,
      value: insuranceNumber,
    });
  }

  const name: Record<string, unknown> = { use: 'official' };
  if (lastName) {
    name.family = lastName;
    name._family = { extension: [{ url: 'http://hl7.org/fhir/StructureDefinition/humanname-own-name', valueString: lastName }] };
  }
  if (firstName) name.given = [firstName];

  const address: Record<string, unknown> = {};
  const addressLine = [street, houseNumber].filter(Boolean).join(' ');
  if (addressLine) {
    address.type = 'both';
    address.line = [addressLine];
    const lineExtensions: Record<string, unknown>[] = [];
    if (street) lineExtensions.push({ url: 'http://hl7.org/fhir/StructureDefinition/iso21090-ADXP-streetName', valueString: street });
    if (houseNumber) lineExtensions.push({ url: 'http://hl7.org/fhir/StructureDefinition/iso21090-ADXP-houseNumber', valueString: houseNumber });
    if (lineExtensions.length) address._line = [{ extension: lineExtensions }];
  }
  if (city) address.city = city;
  if (postalCode) address.postalCode = postalCode;
  if (country) address.country = country;

  const profile = typeof connection.fhirPatientProfile === 'string' && connection.fhirPatientProfile ? connection.fhirPatientProfile : undefined;
  const resource: Record<string, unknown> = {
    resourceType: 'Patient',
    ...(profile ? { meta: { profile: [profile] } } : {}),
    ...(identifier.length ? { identifier } : {}),
    active: true,
    name: [name],
    ...(gender ? { gender } : {}),
    ...(birthDate ? { birthDate } : {}),
    ...(Object.keys(address).length ? { address: [address] } : {}),
  };

  return { firstName, resource };
}

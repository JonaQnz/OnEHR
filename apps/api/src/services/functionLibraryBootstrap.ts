import prisma from '../db/prisma';

type CodeSeed = { packageName: string; name: string; description: string; source: string };

const codeFunctions: CodeSeed[] = [
  { packageName: 'patientTools', name: 'displayName', description: 'Creates a display name from a patient record.', source: 'export function displayName(params) { return [params.title, params.givenName, params.familyName].filter(Boolean).join(" "); }' },
  { packageName: 'patientTools', name: 'ageAt', description: 'Calculates age in full years at an ISO date.', source: 'export function ageAt(params) { const birth = new Date(params.birthDate); const at = new Date(params.at || Date.now()); let age = at.getUTCFullYear() - birth.getUTCFullYear(); const beforeBirthday = at.getUTCMonth() < birth.getUTCMonth() || (at.getUTCMonth() === birth.getUTCMonth() && at.getUTCDate() < birth.getUTCDate()); return Number.isFinite(age) ? age - (beforeBirthday ? 1 : 0) : null; }' },
  { packageName: 'patientTools', name: 'contactSummary', description: 'Formats available address and contact fields.', source: 'export function contactSummary(params) { return [params.street, [params.postalCode, params.city].filter(Boolean).join(" "), params.phone].filter(Boolean).join(" · "); }' },
  { packageName: 'labTools', name: 'latestByCode', description: 'Finds the most recent AQL row for a LOINC code.', source: 'export function latestByCode(params) { return (params.rows || []).filter((row) => row.loincCode === params.code).sort((a, b) => String(b.recordedAt || "").localeCompare(String(a.recordedAt || "")))[0] || null; }' },
  { packageName: 'labTools', name: 'formatQuantity', description: 'Formats magnitude and unit consistently.', source: 'export function formatQuantity(params) { return params.magnitude == null ? "" : `${params.magnitude}${params.unit ? ` ${params.unit}` : ""}`; }' },
  { packageName: 'labTools', name: 'isOutOfRange', description: 'Checks a numeric value against optional reference bounds.', source: 'export function isOutOfRange(params) { return (params.low != null && params.value < params.low) || (params.high != null && params.value > params.high); }' },
  { packageName: 'medicationTools', name: 'activeNames', description: 'Extracts medication names from result rows.', source: 'export function activeNames(params) { return [...new Set((params.rows || []).filter((row) => row.status !== "stopped").map((row) => row.medicationName).filter(Boolean))]; }' },
  { packageName: 'medicationTools', name: 'hasIngredient', description: 'Checks medication rows for an ingredient substring.', source: 'export function hasIngredient(params) { const needle = String(params.ingredient || "").toLowerCase(); return (params.rows || []).some((row) => String(row.medicationName || row.ingredient || "").toLowerCase().includes(needle)); }' },
  { packageName: 'medicationTools', name: 'summary', description: 'Builds a human-readable medication summary.', source: 'export function summary(params) { return [params.medicationName, params.dose, params.route, params.frequency].filter(Boolean).join(" · "); }' },
];

// No AQL seeds: AQL functions exist only as stored queries on EHRbase and are
// listed from there (aqlFunctionService.listAqlFunctions). A row seeded only into
// Forms' own database would never appear and never execute.

/** Idempotently installs the small, documented starter library of code functions. */
export async function ensureDefaultFunctionLibrary(): Promise<void> {
  await Promise.all(codeFunctions.map((item) => prisma.codeFunction.upsert({ where: { packageName_name: { packageName: item.packageName, name: item.name } }, create: item, update: {} })));
}

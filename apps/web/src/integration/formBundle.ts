import { t } from 'core';
/**
 * Client-side view of the "Komplett-Paket" (form bundle, bundleVersion 2.0 or 2.1)
 * the API builds in apps/api/src/services/formBundleService.ts - only the
 * fields the export preview and the import dry-run dialog show.
 */

export type BundleItemType =
  | 'form'
  | 'composition'
  | 'template'
  | 'stored-query'
  | 'widget'
  | 'code-function'
  | 'terminology'
  | 'terminology-reference'
  | 'script-connector';

export interface BundleManifestItem {
  key: string;
  type: BundleItemType;
  id: string;
  name: string;
  version: string;
  checksum: string;
  embedded: boolean;
  /** Belongs to earlier versions of the form only. */
  earlier?: true;
}

export interface BundleTerminologyReference {
  key: string;
  providerId: string;
  label: string;
  bindingId?: string;
  bindingVersion?: string;
  namespace?: string;
  namespaceVersion?: string;
  optional?: boolean;
}

export interface FormBundle {
  /** 2.1 has earlier versions of the form. */
  bundleVersion: '2.0' | '2.1';
  manifest: {
    bundleId: string;
    name: string;
    version: string;
    description: string;
    createdAt: string;
    source: { instance: string; formId: string; lineageId?: string };
    root: string;
    items: BundleManifestItem[];
    dependencies: Array<{ from: string; to: string }>;
  };
  /** Only what the package details show of it. */
  content?: { forms?: Array<{ lineageId: string; earlier?: true }>; terminologies?: Array<{ providerId: string }>; terminologyReferences?: BundleTerminologyReference[] };
  warnings: string[];
}

export type PlanAction = 'create' | 'reuse' | 'conflict' | 'reference';

export interface BundlePlanEntry {
  key: string;
  type: BundleItemType;
  name: string;
  version: string;
  action: PlanAction;
  blocking: boolean;
  message: string;
  earlier?: true;
  /** Only earlier versions need it, and it is left out. */
  skipped?: true;
}

export interface BundlePlan {
  valid: boolean;
  bundle: { name: string; version: string; description: string; createdAt: string; source?: { instance: string } };
  entries: BundlePlanEntry[];
  summary: Record<PlanAction, number> & { blocking: number };
  errors: string[];
}

/** Only when the import was asked to publish. It stops at the first form that cannot be published. */
export interface BundlePublication {
  published: Array<{ id: string; name: string; version: string }>;
  failed?: { id: string; name: string; message: string };
}

/** Display order = import order (terminology first, root form last). */
export const BUNDLE_TYPE_ORDER: BundleItemType[] = [
  'terminology',
  'terminology-reference',
  'template',
  'stored-query',
  'widget',
  'code-function',
  'script-connector',
  'form',
  'composition',
];

export const BUNDLE_TYPE_LABELS: Record<BundleItemType, string> = {
  form: t('Formulare'),
  composition: t('Kompositionen'),
  template: t('openEHR-Templates'),
  'stored-query': t('AQL Stored Queries'),
  widget: 'Widgets',
  'code-function': t('Code-Funktionen'),
  terminology: t('Eigene Terminologien'),
  'terminology-reference': t('Externe Terminologien'),
  'script-connector': t('Script-Connectoren'),
};

export const PLAN_ACTION_LABELS: Record<PlanAction, string> = {
  create: t('Neu'),
  reuse: t('Vorhanden'),
  conflict: t('Konflikt'),
  reference: t('Referenz'),
};

export function isFormBundle(value: unknown): value is FormBundle {
  return Boolean(value && typeof value === 'object' && ['2.0', '2.1'].includes((value as { bundleVersion?: string }).bundleVersion!));
}

/** Groups by type in BUNDLE_TYPE_ORDER, dropping empty groups. */
export function groupByType<T extends { type: BundleItemType }>(items: T[]): Array<{ type: BundleItemType; label: string; items: T[] }> {
  return BUNDLE_TYPE_ORDER
    .map((type) => ({ type, label: BUNDLE_TYPE_LABELS[type], items: items.filter((item) => item.type === type) }))
    .filter((group) => group.items.length > 0);
}

export function bundleFileName(name: string, version: string): string {
  const safe = (value: string) => value.trim().replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^_+|_+$/g, '');
  return `${safe(name) || t('Formular')}_${safe(version) || 'v'}_Paket.json`;
}

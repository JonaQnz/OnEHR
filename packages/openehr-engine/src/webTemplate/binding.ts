import type { CanonicalForm } from 'core';
import type { OpenEhrPathMapping } from './pathIndex';

type Mapping = { path?: string; flatPath?: string; rmType?: string };
type Field = { id?: string; name?: string; binding?: unknown };
type Registry = CanonicalForm['bindings'];

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function mapping(value: unknown): Mapping | undefined {
  if (!value || typeof value !== 'object') return;
  const raw = value as Record<string, unknown>;
  const source = raw.openehr && typeof raw.openehr === 'object' ? raw.openehr as Record<string, unknown> : raw;
  const path = text(source.path);
  const flatPath = text(source.flatPath);
  if (!path && !flatPath) return;
  const rmType = text(source.rmType);
  return { ...(path && { path }), ...(flatPath && { flatPath }), ...(rmType && { rmType }) };
}

// The parser can generate a short runtime id and a template-prefixed name.
// Older definitions use either key and either a direct or wrapped binding.
export function fieldBinding(field: Field, registry?: Registry) {
  const inline = mapping(field.binding);
  const legacy = (field.id && registry?.[field.id]?.openehr) || (field.name && registry?.[field.name]?.openehr) || undefined;
  return { inline, legacy, binding: inline ?? mapping(legacy) };
}

// A FLAT-only binding is safe for a canonical write only when unambiguous.
export function indexFlatPaths(paths: Map<string, OpenEhrPathMapping>) {
  const index = new Map<string, string | undefined>();
  for (const [path, mapping] of paths) {
    for (const { flatPath } of [mapping, ...(mapping.alternatives || [])]) {
      index.set(flatPath, !index.has(flatPath) || index.get(flatPath) === path ? path : undefined);
    }
  }
  return index;
}

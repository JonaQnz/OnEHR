/**
 * A server body may only replace the form being edited when it carries a
 * canonical definition. The builder reads form.canonical_json on every
 * render, so an error payload or a body from a mismatched API version must
 * never be adopted as the form.
 */
export function hasCanonicalDefinition(value: unknown): value is { canonical_json: Record<string, any> } {
  const canonical = (value as { canonical_json?: unknown } | null | undefined)?.canonical_json;
  return typeof canonical === 'object' && canonical !== null;
}

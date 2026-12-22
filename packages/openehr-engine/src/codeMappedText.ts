interface CodeMappedField {
  codeMappings?: { enabled?: boolean } | undefined;
  options?: ReadonlyArray<{ value: string }> | undefined;
}

/** A field for text with attached codes can also hold the text alone, e.g.
 * set by a script. Without this a DV_CODED_TEXT would take the sentence for
 * a code. Undefined for every other field and for a chosen option. */
export function codeMappedText(field: CodeMappedField | undefined, value: unknown): Record<string, unknown> | undefined {
  if (!field?.codeMappings?.enabled || typeof value !== 'string') return undefined;
  return field.options?.some((option) => option.value === value) ? undefined : { value };
}

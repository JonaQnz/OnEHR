import { currentLanguage, formInLanguage, formName, type CanonicalForm } from 'core';

/** A stored form as the reader of this page sees it. Only for showing: never save the result. */
export function inReadersLanguage<T extends { name: string; canonical_json?: unknown }>(form: T): T {
  const definition = form.canonical_json as CanonicalForm | undefined;
  return { ...form, name: formName(form, currentLanguage()), ...(definition?.layout ? { canonical_json: formInLanguage(definition, currentLanguage()) } : {}) };
}

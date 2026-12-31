/**
 * The texts of a form in several languages.
 *
 * A form is written in one language, `settings.defaultLocale`. Each text can
 * bring translations along, kept next to it, the way a WebTemplate keeps
 * `localizedNames` next to `name`. What is not translated is shown in the
 * language of the form.
 *
 * Only what people read changes with the language. Ids, codes and what is
 * written to the openEHR server stay the same in every language.
 */
import type { CanonicalForm, FormElementLayout, Translations } from '../canonical';
import { COMPOSITION_EXTENSION_KEY } from '../composition';
import { languageCode, localeOf, SOURCE_LANGUAGE } from '../i18n';

type AnyForm = Pick<CanonicalForm, 'layout'> & Partial<Pick<CanonicalForm, 'name' | 'settings' | 'locales'>> & { extensions?: object };
type Owner = Record<string, any>;

/** The language the texts of a form are written in. */
export function formLanguage(form: Partial<Pick<CanonicalForm, 'settings'>>): string {
  return languageCode(form.settings?.defaultLocale) || SOURCE_LANGUAGE;
}

/** One text of a form. */
export interface FormText {
  /** Where it stands in this form, for `translateForm`. */
  id: string;
  /** What kind of text: a property such as `label`, `placeholder` or `text` (of an option). */
  kind: string;
  /** The name of the element an option, a hint or a description belongs to. */
  of?: string;
  text: string;
  translations: Record<string, string>;
}

interface Text { text: string; translations: Record<string, string> }
type Change = (text: FormText) => Text;

const isRecord = (value: unknown): value is Owner => typeof value === 'object' && value !== null && !Array.isArray(value);
const written = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/**
 * Changes the texts of one object. The designer writes some texts twice, e.g. a
 * description as the help text as well. Both are one text and change together.
 */
function changeTexts<T extends Owner>(owner: T, kinds: readonly string[], translations: Translations | undefined, at: { id: string; of?: string }, change: Change): { owner: T; translations: Translations | undefined } {
  const result: Owner = { ...owner };
  const all: Translations = { ...translations };
  const done = new Map<string, Text>();
  for (const kind of kinds) {
    const text = owner[kind];
    if (!written(text)) continue;
    const before = done.get(text);
    const known = () => Object.assign({}, ...kinds.filter((other) => owner[other] === text).reverse().map((other) => translations?.[other]));
    const changed = before ?? change({ id: `${at.id}/${kind}`, kind, ...(at.of ? { of: at.of } : {}), text, translations: known() });
    done.set(text, changed);
    result[kind] = changed.text;
    // Kept once, with the first of them.
    if (!before && Object.keys(changed.translations).length) all[kind] = changed.translations;
    else delete all[kind];
  }
  return { owner: result as T, translations: Object.keys(all).length ? all : undefined };
}

function changeOwner<T extends Owner>(owner: T, kinds: readonly string[], at: { id: string; of?: string }, change: Change): T {
  const { owner: result, translations } = changeTexts(owner, kinds, owner.translations, at, change);
  const { translations: _, ...rest } = result;
  return (translations ? { ...rest, translations } : rest) as T;
}

function changeNode(node: FormElementLayout, id: string, form: AnyForm, change: Change): FormElementLayout {
  // A generated form can keep its labels apart, see resolveLabel (form-runtime).
  const label = node.label || form.locales?.en?.[`[name='${node.name || node.id}']`]?.label;
  // Rows, columns and the form itself show no text of their own.
  const structural = ['form', 'row', 'column', 'line-break'].includes(node.type);
  const result = structural ? { ...node }
    : changeOwner({ ...node, ...(label ? { label } : {}) }, ['label', 'content', 'description', 'helpText', 'placeholder'], { id, ...(label ? { of: label } : {}) }, change);
  if (!node.label && result.label === label) delete result.label;
  const of = label ? { of: label } : {};
  if (node.options) {
    result.options = node.options.map((option, index) => {
      const changed = changeOwner(option, ['text'], { id: `${id}/options/${index}`, ...of }, change);
      if (changed.text === option.text) return changed;
      // What the template calls it does not depend on what is shown.
      const { rmValue, ...rest } = { ...changed, rmValue: option.rmValue ?? option.text };
      return rmValue === rest.text ? rest : { ...rest, rmValue };
    });
  }
  if (node.validation?.regexMessage) result.validation = changeOwner(node.validation, ['regexMessage'], { id: `${id}/validation`, ...of }, change);
  if (node.children) result.children = node.children.map((child, index) => changeNode(child, `${id}/${index}`, form, change));
  return result;
}

function changeComposition(composition: Owner, change: Change): Owner {
  const list = (value: unknown, each: (entry: Owner, index: number) => Owner) =>
    (Array.isArray(value) ? value.map((entry, index) => (isRecord(entry) ? each(entry, index) : entry)) : value);
  return {
    ...composition,
    pages: list(composition.pages, (page, pageIndex) => {
      const id = `pages/${pageIndex}`;
      const of = written(page.title) ? { of: page.title } : {};
      return {
        ...changeOwner(page, ['title', 'description'], { id, ...of }, change),
        blocks: list(page.blocks, (block, index) => {
          const at = { id: `${id}/blocks/${index}`, ...(written(block.title) ? { of: block.title } : of) };
          const changed = changeOwner(block, ['title', 'content'], at, change);
          if (!isRecord(block.fieldLabelOverrides)) return changed;
          const { fieldLabelTranslations: _, ...rest } = changed;
          // Two fields with the same name are still two fields.
          const labels = Object.entries(block.fieldLabelOverrides).map(([field, label]) =>
            changeTexts({ [field]: label }, [field], block.fieldLabelTranslations?.[field] && { [field]: block.fieldLabelTranslations[field] }, { ...at, id: `${at.id}/fields` }, change));
          const translations = Object.assign({}, ...labels.map((label) => label.translations));
          return { ...rest, fieldLabelOverrides: Object.assign({}, ...labels.map((label) => label.owner)), ...(Object.keys(translations).length ? { fieldLabelTranslations: translations } : {}) };
        }),
        // The slot of a block only repeats the block's title.
        layout: list(page.layout, (entry, index) => (entry.element === 'block' ? entry : changeOwner(entry, ['label', 'content'], { id: `${id}/layout/${index}`, ...of }, change))),
      };
    }),
  };
}

/** Goes through every text of a form and returns the form with the changed ones. */
function changeForm<T extends AnyForm>(form: T, change: Change): T {
  // A form made of others may have no layout of its own.
  const result: AnyForm = { ...form, ...(form.layout ? { layout: changeNode(form.layout, 'layout', form, change) } : {}) };
  const description = form.settings?.description;
  const own = changeTexts({ ...(form.name ? { name: form.name } : {}), ...(description ? { description } : {}) } as Owner, ['name', 'description'], form.settings?.translations, { id: 'form', ...(form.name ? { of: form.name } : {}) }, change);
  if (form.name) result.name = own.owner.name;
  if (form.settings || own.translations) {
    const { translations: _, ...settings } = form.settings || {};
    result.settings = { ...settings, ...(description ? { description: own.owner.description } : {}), ...(own.translations ? { translations: own.translations } : {}) };
  }
  const composition = (form.extensions as Owner | undefined)?.[COMPOSITION_EXTENSION_KEY];
  if (isRecord(composition)) result.extensions = { ...form.extensions, [COMPOSITION_EXTENSION_KEY]: changeComposition(composition, change) };
  return result as T;
}

/**
 * The same form written in another language: translations become its texts, and
 * the texts so far become translations. What has no translation stays as it is.
 * Both for showing a form and for giving it another language of its own.
 */
export function formInLanguage<T extends AnyForm>(form: T, language: string): T {
  const from = formLanguage(form);
  if (language === from) return form;
  const changed = changeForm(form, (text) => inLanguage(text, from, language));
  return { ...changed, settings: { ...changed.settings, defaultLocale: localeOf(language) } };
}

function inLanguage({ text, translations }: Text, from: string, to: string): Text {
  const { [to]: translated, ...others } = translations;
  // The same in both languages: nobody has translated it yet.
  return { text: translated || text, translations: translated === text ? others : { ...others, [from]: text } };
}

/** The name of a form in a language. Cheaper than translating all of it. */
export function formName(form: { name: string; canonical_json?: unknown }, language: string): string {
  const settings = isRecord(form.canonical_json) && isRecord(form.canonical_json.settings) ? form.canonical_json.settings as NonNullable<CanonicalForm['settings']> : {};
  return (language !== formLanguage({ settings }) && settings.translations?.name?.[language]) || form.name;
}

/** Every text of a form, in the order it is read. */
export function formTexts(form: AnyForm): FormText[] {
  const texts: FormText[] = [];
  changeForm(form, (text) => { texts.push(text); return text; });
  // The name of the form comes first, not after its content.
  return [...texts.filter(({ id }) => id.startsWith('form/')), ...texts.filter(({ id }) => !id.startsWith('form/'))];
}

/** Sets translations by the ids of `formTexts`. An empty text removes one. */
export function translateForm<T extends AnyForm>(form: T, language: string, texts: Readonly<Record<string, string>>): T {
  return changeForm(form, ({ id, text, translations }) => {
    const { [language]: before, ...others } = translations;
    const now = (texts[id] ?? before ?? '').trim();
    return { text, translations: now ? { ...others, [language]: now } : others };
  });
}

const YES_NO = [
  { value: 'true', text: 'Ja', translations: { text: { en: 'Yes' } } },
  { value: 'false', text: 'Nein', translations: { text: { en: 'No' } } },
];
/** The answers to a yes or no question as options, for a form in this language. */
export function yesNoOptions(language: string = SOURCE_LANGUAGE): Array<{ value: string; text: string; translations?: Translations }> {
  return YES_NO.map((option) => changeOwner(option, ['text'], { id: '' }, (text) => (language === SOURCE_LANGUAGE ? text : inLanguage(text, SOURCE_LANGUAGE, language))));
}

/** The fields of a template with their texts in the language of a form, for the palette of the designer. */
export function fieldsInLanguage<T extends { label: string; parentName?: string; translations?: Translations; parentTranslations?: Translations; options?: Array<{ value: string; text: string; rmValue?: string; translations?: Translations }> }>(fields: readonly T[], language: string): T[] {
  if (language === SOURCE_LANGUAGE) return [...fields];
  return fields.map((field) => {
    const { label, translations, options } = field;
    const node = changeNode({ type: 'field', label, ...(translations ? { translations } : {}), ...(options ? { options } : {}) }, '', { layout: { type: 'form' } }, (text) => inLanguage(text, SOURCE_LANGUAGE, language));
    const folder = field.parentName ? inLanguage({ text: field.parentName, translations: field.parentTranslations?.label || {} }, SOURCE_LANGUAGE, language) : undefined;
    return { ...field, ...(node.label ? { label: node.label } : {}), ...(node.translations ? { translations: node.translations } : {}), ...(node.options ? { options: node.options } : {}), ...(folder ? { parentName: folder.text, parentTranslations: { label: folder.translations } } : {}) };
  });
}

/**
 * What the template calls the parts of a form in a language, by the ids of
 * `formTexts`. `sure` if the form still uses a name from the template, so the
 * translation means the same. An author may have given a field another meaning
 * with a name of their own.
 */
export function templateTranslations(form: AnyForm, template: { layout?: FormElementLayout; fields?: ReadonlyArray<{ openehrPath: string; label: string; translations?: Translations; options?: FormElementLayout['options'] }> }, language: string): Record<string, { text: string; sure: boolean }> {
  type Source = Pick<FormElementLayout, 'label' | 'translations' | 'options'>;
  const byPath = new Map<string, Source>();
  const collect = (node: FormElementLayout) => {
    if (node.binding?.path) byPath.set(node.binding.path, node);
    node.children?.forEach(collect);
  };
  if (template.layout) collect(template.layout);
  for (const field of template.fields || []) if (!byPath.has(field.openehrPath)) byPath.set(field.openehrPath, field as Source);

  const found: Record<string, { text: string; sure: boolean }> = {};
  const compare = (id: string, text: string | undefined, source: { text: string | undefined; translations: Record<string, string> | undefined }) => {
    // The parser writes German names where the template has them.
    const name = language === SOURCE_LANGUAGE ? source.text : source.translations?.[language];
    if (!text || !name) return;
    found[id] = { text: name, sure: [source.text, ...Object.values(source.translations || {})].includes(text) };
  };
  const visit = (node: FormElementLayout, id: string) => {
    const source = node.binding?.path ? byPath.get(node.binding.path) : undefined;
    if (source) {
      compare(`${id}/label`, node.label || form.locales?.en?.[`[name='${node.name || node.id}']`]?.label, { text: source.label, translations: source.translations?.label });
      node.options?.forEach((option, index) => {
        const same = source.options?.find(({ value }) => value === option.value);
        if (same) compare(`${id}/options/${index}/text`, option.text, { text: same.text, translations: same.translations?.text });
      });
    }
    node.children?.forEach((child, index) => visit(child, `${id}/${index}`));
  };
  visit(form.layout, 'layout');
  return found;
}

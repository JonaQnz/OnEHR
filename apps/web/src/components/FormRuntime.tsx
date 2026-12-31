import {
  Fragment,
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ChangeEvent, CSSProperties, FormEvent, ReactNode } from 'react';
import type {
  CanonicalForm,
  FormDefinitionV1,
  FormElementLayout,
  FormScriptChangeSource,
  FormScriptEventName,
  RuntimeFieldDescriptor,
  RuntimeValues,
  RuntimeValidationIssue,
  FormSessionRuntimeContext,
  CodeMappingValue,
  CodeMappingTerminologyOption,
  TerminologyConcept,
  TerminologyValidationOutcome,
} from 'core';
import * as CoreRuntime from 'core';
import { currentLanguage, currentLocale, formInLanguage, isBlockingIssue, t } from 'core';
import { API_BASE_URL } from '../integration/apiBaseUrl';
import { dateInputValue } from '../utils/dateInput';
import { everyRow, pathIn, rowsIn, rowsOf, withRows, type GroupRow, type RowStep } from '../utils/groupRows';
import { openIssuesText } from '../utils/openIssuesText';
import { ExtensionSlot, ExtensionWrapperSlot, useFrontendPlugins } from './FrontendPluginRegistry';
import { FieldBody, focusFirstInvalid } from './FieldBody';
import './layout/formRows.css';
import {
  FormScriptClient,
  type FormScriptFieldMessage,
  type FormScriptFieldProvenance,
  type FormScriptLifecycleResult,
  type FormScriptPrefillConflict,
  type FormScriptUiState,
} from '../scripting/runtime/FormScriptClient';
import { PrefillConflictDialog, type PrefillConflictItem } from './PrefillConflictDialog';

type RuntimeDefinition = CanonicalForm | FormDefinitionV1;

interface GroupContext {
  groupId: string;
  index: number;
  row: GroupRow;
  disabled: boolean;
  /** The way to this row, itself included: what is in it has its path from here. */
  steps: RowStep[];
  /** Stays with the row when it moves, see rowKeysRef. */
  rowKey: string;
}

export interface RuntimeRendererProps {
  field: RuntimeFieldDescriptor;
  node: FormElementLayout;
  value: unknown;
  /** The first blocking (isBlockingIssue - see packages/core/form-runtime)
   * issue for this field, kept for backward compatibility with renderers
   * written before multi-issue/severity support - prefer `issues` (all
   * issues, own severity each) in new renderers. */
  error?: RuntimeValidationIssue;
  /** Every issue currently attached to this field - errors and warnings
   * alike, in the order form-runtime/form-script produced them. */
  issues?: RuntimeValidationIssue[];
  disabled: boolean;
  onChange: (value: unknown) => void;
}

export type RuntimeRenderer = (props: RuntimeRendererProps) => ReactNode;

export interface FormRuntimeProps {
  definition: RuntimeDefinition;
  initialValues?: RuntimeValues;
  /**
   * Set where the values are a document that already exists, which then gets no
   * default values: 'open' while it is being edited, 'final' where it is only
   * shown. A final document also keeps every stored value, whatever the
   * script computes, and its script calls no connectors when it is opened.
   */
  stored?: 'open' | 'final';
  readOnly?: boolean;
  busy?: boolean;
  showSubmit?: boolean;
  formElementId?: string;
  submitLabel?: string;
  patientId?: string;
  ehrId?: string;
  encounterId?: string;
  sessionId?: string;
  /** Trusted host override. Required fields are deliberately never hidden. */
  hiddenFieldIds?: string[];
  /** Trusted host override: per-field display-label override, keyed by
   * field id. Cosmetic only - never changes validation, options, or any
   * other field behavior, and never touches the Form Section's own
   * canonical label (a Composition block's per-instance rename). */
  fieldLabelOverrides?: Record<string, string>;
  /** Server-loaded data such as the last Flat Composition; never merged into form values. */
  runtimeContext?: FormSessionRuntimeContext;
  rendererOverrides?: Record<string, RuntimeRenderer>;
  onValuesChange?: (values: RuntimeValues) => void;
  mode?: 'create' | 'edit' | 'view' | 'preview' | 'prefill';
  onSubmit?: (values: RuntimeValues) => void | Promise<void | false>;
  /** Shows this Form Section's own name/version as an `<h1>` above its
   * fields. Default true (a standalone runtime page has nothing else to
   * announce the form). A host that already shows its own title for this
   * form - a Composition block's card header, e.g. - should pass false to
   * avoid a second, redundant heading right above the first. */
  showHeader?: boolean;
  /** Where codes are looked up. A patient link has its own address, limited to this form. */
  terminologyUrl?: string;
  /** Drops the outer white bordered card this component normally draws
   * around itself. Default false. A host that already provides its own
   * bordered container - again, a Composition block's card - should pass
   * true, so an embedded Form Section doesn't end up boxed a second time
   * inside a box it's already inside. */
  chromeless?: boolean;
  /** Shows every field's validation issues immediately, bypassing the
   * normal touched/blurred gating (see the `touchedFields`-based visibility
   * rule below). Intended for FormBuilder's own Preview tab, where the
   * designer is deliberately testing rules and gating would only get in
   * the way. Default false/undefined - a real clinician-facing form keeps
   * the gating so a freshly opened form isn't immediately loud with
   * warnings on empty fields. */
  alwaysShowValidation?: boolean;
}

export interface FormRuntimeHandle {
  check(finalize: boolean): Promise<void>;
  runLifecycle(name: FormScriptEventName): Promise<FormScriptLifecycleResult>;
  applyValues(values: RuntimeValues, source?: FormScriptChangeSource, emitChanges?: boolean): void;
  getValues(): RuntimeValues;
}

function idOf(node: FormElementLayout): string | undefined {
  return node.id || node.name;
}

/** Flattens a repeatable container's own children down to its actual LEAF
 * fields, descending through any 'row'/'column'/plain-container structural
 * wrapper (see NON_FIELD_LAYOUT_TYPES) - used for a 'table' displayMode
 * group's own column set (P0.2 audit, 2026-09-05). A real archetype-driven
 * layout always nests a field at least one row/column deep (container >
 * row > column > field), so without this flattening step, table mode would
 * never find any columns at all on a real form. Does NOT descend into a
 * nested repeatable container - one table cell rendering another whole
 * repeatable group makes no sense, see collectInnerGroups. */
function collectTableColumns(node: FormElementLayout): FormElementLayout[] {
  const columns: FormElementLayout[] = [];
  const walk = (current: FormElementLayout) => {
    if (current !== node && current.type === 'container' && current.repeatable === true) return;
    if (!CoreRuntime.NON_FIELD_LAYOUT_TYPES.has(current.type)) { columns.push(current); return; }
    current.children?.forEach(walk);
  };
  node.children?.forEach(walk);
  return columns;
}

/** The repeatable groups directly inside a repeatable container. In a table
 * they come below the row they belong to. */
function collectInnerGroups(node: FormElementLayout): FormElementLayout[] {
  return (node.children ?? []).flatMap((child) => (
    child.type === 'container' && child.repeatable === true ? [child] : collectInnerGroups(child)));
}

function inputType(node: FormElementLayout): string {
  if (node.type === 'input-date-time') return 'datetime-local';
  if (node.type === 'input-time') return 'time';
  if (node.type === 'input-date') return 'date';
  // input-proportion has its own dedicated branch below (a {numerator,
  // denominator?} object, never a bare number) - never reaches this
  // generic fallback, so it's deliberately not included here.
  if (node.type === 'input-number') return 'number';
  return 'text';
}

function isEmpty(value: unknown): boolean {
  return value === undefined
    || value === null
    || value === ''
    || (Array.isArray(value) && value.length === 0);
}

function fieldIdFromIssuePath(path: string): string {
  const finalSegment = path.includes('.') ? path.slice(path.lastIndexOf('.') + 1) : path;
  return finalSegment.replace(/\[\d+\].*$/, '');
}

function inputStyle(invalid: boolean, disabled: boolean): CSSProperties {
  return {
    width: '100%',
    padding: '0.55rem 0.7rem',
    border: `1px solid ${invalid ? '#dc2626' : '#cbd5e1'}`,
    borderRadius: '6px',
    background: disabled ? '#f8fafc' : 'white',
  };
}

// Above this many options, "CodedWithOther" switches its coded half from
// radio buttons to a <select> (matching deriveDefaultWidget's own 4-option
// radio/select threshold for a plain coded field) - a handful of real
// Diagnosis.v1.1.1 fields (severity, diagnostic_certainty, ...) all stay
// well under this, but the component still needs to hold up for a larger
// coded-or-free-text field elsewhere.
const CODED_WITH_OTHER_RADIO_THRESHOLD = 6;
const OTHER_SENTINEL = '__allow_free_text_other__';

/**
 * "DV_CODED_TEXT + DV_TEXT → Coded Choice + 'Other / free text'"
 * (OPT constraint engine architecture, section 19) - the live widget for
 * `node.uiElement === 'CodedWithOther'`. Only ever offered on a field with
 * `field.allowFreeText` (set at import time from the constraint model, see
 * webTemplateParser.ts) - a value outside `field.options` is a deliberate,
 * valid free-text entry, both to validateRuntimeValues and to the
 * serializer (setFlatValue/buildLeafDvValue fall back to plain DV_TEXT for
 * exactly this case), not a bug in this widget.
 *
 * A hooks-owning function component (not a plain helper called inline from
 * `fieldInput`) is required here - React's rules of hooks forbid calling
 * useState/useEffect from a conditionally-invoked plain function.
 */
function CodedWithOtherInput({
  field, value, disabled, invalid, inputName, onChange,
}: {
  field: RuntimeFieldDescriptor;
  value: unknown;
  disabled: boolean;
  invalid: boolean;
  inputName: string;
  onChange: (next: unknown) => void;
}) {
  const matchesOption = typeof value === 'string' && field.options.some((option) => option.value === value);
  const hasFreeTextValue = typeof value === 'string' && value !== '' && !matchesOption;
  const [otherMode, setOtherMode] = useState(hasFreeTextValue);
  // A value change from outside this widget (form reset, edit-mode load,
  // FormScript setValue) that turns out to be free text must still flip the
  // widget into "Anderer Wert" mode - otherwise a real stored free-text
  // value would render as nothing selected at all.
  useEffect(() => {
    if (hasFreeTextValue) setOtherMode(true);
  }, [hasFreeTextValue]);

  const selectOther = () => { setOtherMode(true); onChange(''); };
  const selectOption = (optionValue: string) => { setOtherMode(false); onChange(optionValue); };
  const style = inputStyle(invalid, disabled);

  const codedControl = field.options.length > CODED_WITH_OTHER_RADIO_THRESHOLD ? (
    <select
      style={style}
      disabled={disabled}
      value={otherMode ? OTHER_SENTINEL : (typeof value === 'string' ? value : '')}
      onChange={(event) => (event.target.value === OTHER_SENTINEL ? selectOther() : selectOption(event.target.value))}
    >
      <option value="">{t('Bitte auswählen')}</option>
      {field.options.map((option) => <option key={option.value} value={option.value}>{option.text}</option>)}
      <option value={OTHER_SENTINEL}>{t('Anderer Wert …')}</option>
    </select>
  ) : (
    <div style={{ display: 'grid', gap: '0.4rem' }}>
      {field.options.map((option) => (
        <label key={option.value} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input type="radio" name={inputName} disabled={disabled} checked={!otherMode && value === option.value} onChange={() => selectOption(option.value)} />
          {option.text}
        </label>
      ))}
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <input type="radio" name={inputName} disabled={disabled} checked={otherMode} onChange={selectOther} />
        {t('Anderer Wert …')}
      </label>
    </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
      {codedControl}
      {otherMode && (
        <input
          style={style}
          type="text"
          disabled={disabled}
          value={typeof value === 'string' && !matchesOption ? value : ''}
          placeholder={t('Freitext eingeben …')}
          onChange={(event) => onChange(event.target.value)}
          autoFocus
        />
      )}
    </div>
  );
}

// Above this many options, an "autocomplete"-suggested field (see
// deriveDefaultWidget) with no enumerable option list at all can't actually
// search against anything - it degrades to a plain text input rather than a
// permanently-empty, broken search box. This is the one case the section 19
// rule table calls "large/external terminology" without this app having any
// live terminology-search backend for a *native* DV_CODED_TEXT field wired
// up yet (unlike the separate, designer-configured codeMappings feature) -
// see docs/features/opt-constraint-engine-analysis.md.
function AutocompleteInput({
  field, value, disabled, invalid, onChange,
}: {
  field: RuntimeFieldDescriptor;
  value: unknown;
  disabled: boolean;
  invalid: boolean;
  onChange: (next: unknown) => void;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const style = inputStyle(invalid, disabled);

  useEffect(() => {
    function onOutsideClick(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onOutsideClick);
    return () => document.removeEventListener('mousedown', onOutsideClick);
  }, []);

  if (field.options.length === 0) {
    return <input style={style} type="text" autoComplete="off" disabled={disabled} value={String(value ?? '')} placeholder={t('Freitext eingeben …')} onChange={(event) => onChange(event.target.value)} />;
  }

  const selectedOption = field.options.find((option) => option.value === value);
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = normalizedQuery
    ? field.options.filter((option) => option.text.toLowerCase().includes(normalizedQuery) || option.value.toLowerCase().includes(normalizedQuery)).slice(0, 50)
    : field.options.slice(0, 50);

  const commit = (optionValue: string) => { onChange(optionValue); setOpen(false); setQuery(''); };

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <input
        style={style}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        disabled={disabled}
        value={open ? query : (selectedOption?.text ?? '')}
        placeholder={t('Suchen …')}
        onFocus={() => { setOpen(true); setQuery(''); setHighlighted(0); }}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); setHighlighted(0); }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') { event.preventDefault(); setHighlighted((current) => Math.min(current + 1, filtered.length - 1)); }
          else if (event.key === 'ArrowUp') { event.preventDefault(); setHighlighted((current) => Math.max(current - 1, 0)); }
          else if (event.key === 'Enter') { event.preventDefault(); const match = filtered[highlighted]; if (match) commit(match.value); }
          else if (event.key === 'Escape') setOpen(false);
        }}
      />
      {!open && selectedOption && !disabled && (
        <button
          type="button"
          aria-label={t('Auswahl löschen')}
          onClick={() => onChange(undefined)}
          style={{ position: 'absolute', right: '0.5rem', top: '50%', transform: 'translateY(-50%)', border: 0, background: 'transparent', color: '#64748b', cursor: 'pointer' }}
        >
          ×
        </button>
      )}
      {open && (
        <ul
          role="listbox"
          style={{ position: 'absolute', zIndex: 20, top: '100%', left: 0, right: 0, margin: '0.25rem 0 0', padding: '0.25rem', listStyle: 'none', background: 'white', border: '1px solid #cbd5e1', borderRadius: '6px', maxHeight: '14rem', overflowY: 'auto', boxShadow: '0 4px 12px rgba(15, 23, 42, 0.12)' }}
        >
          {filtered.length === 0 && <li style={{ padding: '0.4rem 0.6rem', color: '#64748b', fontSize: '0.85rem' }}>{t('Keine Treffer')}</li>}
          {filtered.map((option, index) => (
            <li
              key={option.value}
              role="option"
              aria-selected={index === highlighted}
              onMouseDown={(event) => { event.preventDefault(); commit(option.value); }}
              onMouseEnter={() => setHighlighted(index)}
              style={{ padding: '0.4rem 0.6rem', borderRadius: '4px', cursor: 'pointer', background: index === highlighted ? '#eef2ff' : 'transparent' }}
            >
              {option.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Fetch helpers for the generic, provider-agnostic `/api/terminology/*`
 * routes (apps/api/src/routes/terminologyRoutes.ts) - this component never
 * knows or cares which backend (HAPI or otherwise) actually answers. See
 * TerminologyBindingEditor (FormBuilder.tsx) for the Designer-side sibling
 * that configures `terminology.providerId`/`bindingId`/etc. in the first
 * place. */
const TERMINOLOGY_MISSING = t('Hier noch nicht hinterlegt. Bitte den Code von Hand eingeben.');

/** Up to this many codes are offered without typing. */
const SHORT_LIST = 20;

async function fetchTerminologySearch(url: string, terminology: CodeMappingTerminologyOption, query: string, signal: AbortSignal): Promise<TerminologyConcept[]> {
  const params = new URLSearchParams({ provider: terminology.providerId || '', query });
  if (terminology.bindingId) params.set('bindingId', terminology.bindingId);
  if (terminology.bindingVersion) params.set('bindingVersion', terminology.bindingVersion);
  if (terminology.namespace) params.set('namespace', terminology.namespace);
  if (terminology.namespaceVersion) params.set('namespaceVersion', terminology.namespaceVersion);
  params.set('limit', String(SHORT_LIST + 1));
  const response = await fetch(`${url}/search?${params.toString()}`, { signal });
  if (response.status === 404) throw new Error(TERMINOLOGY_MISSING);
  if (!response.ok) throw new Error(t('Terminologie-Suche fehlgeschlagen.'));
  return response.json();
}

async function fetchTerminologyValidate(url: string, terminology: CodeMappingTerminologyOption, code: string): Promise<TerminologyValidationOutcome> {
  const params = new URLSearchParams({ provider: terminology.providerId || '', code });
  if (terminology.bindingId) params.set('bindingId', terminology.bindingId);
  if (terminology.bindingVersion) params.set('bindingVersion', terminology.bindingVersion);
  if (terminology.namespace) params.set('namespace', terminology.namespace);
  if (terminology.namespaceVersion) params.set('namespaceVersion', terminology.namespaceVersion);
  try {
    const response = await fetch(`${url}/validate?${params.toString()}`);
    // A non-2xx here (network error already thrown below; this covers HTTP-
    // level failures like an unregistered/uninstalled provider, 404'd by
    // terminologyRoutes.ts) is deliberately folded into 'unreachable', not
    // silently ignored - see [[Section D: no silent free-text fallback]] in
    // the terminology plan: a configured-but-currently-unavailable provider
    // must still surface as "can't verify right now", never as if no
    // provider had ever been configured at all.
    if (!response.ok) return { status: 'unreachable', message: `HTTP ${response.status}` };
    return await response.json();
  } catch (error) {
    return { status: 'unreachable', message: error instanceof Error ? error.message : String(error) };
  }
}

type CodeIssue = { message: string; severity: 'error' | 'warning' };
const mappingsOf = (value: unknown): CodeMappingValue[] => {
  const mappings = value && typeof value === 'object' ? (value as { mappings?: unknown }).mappings : undefined;
  return Array.isArray(mappings) ? mappings : [];
};
/** A checked code: the field decides which catalogue is asked, and how strictly. */
const checkedCode = (fieldId: string, terminologyId: string, code: string) => JSON.stringify([fieldId, terminologyId, code]);

/**
 * The `mapping.code` input for a `codeMappings` terminology entry once it
 * carries a `providerId` (search-while-typing against a real terminology
 * server) - see AutocompleteInput just above for the sibling that filters
 * static, already-loaded `field.options` instead; this one calls out to
 * `/api/terminology/search` live. A `providerId`-less terminology option
 * keeps the plain, unvalidated text `<input>` (see the codeMappings render
 * branch in `fieldInput` below) exactly as before this feature existed.
 */
function TerminologyCodeInput({
  url, terminology, mapping, disabled, onChange, onValidation,
}: {
  url: string;
  terminology: CodeMappingTerminologyOption;
  mapping: CodeMappingValue;
  disabled: boolean;
  onChange: (next: CodeMappingValue) => void;
  /** What the check says about a code, which may no longer be the one entered. */
  onValidation: (code: string, issue: CodeIssue | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<TerminologyConcept[]>([]);
  const [highlighted, setHighlighted] = useState(0);
  const [loading, setLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const abortRef = useRef<AbortController | undefined>(undefined);
  // Unknown until the field is used for the first time.
  const [isShort, setIsShort] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    function onOutsideClick(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onOutsideClick);
    return () => { document.removeEventListener('mousedown', onOutsideClick); abortRef.current?.abort(); clearTimeout(debounceRef.current); };
  }, []);

  const runSearch = (query: string) => {
    abortRef.current?.abort();
    const browse = query.trim().length < 2;
    if (browse && isShort === false) { setResults([]); setLoading(false); setSearchError(null); return; }
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setSearchError(null);
    const listing = browse && !(isShort && query.trim());
    fetchTerminologySearch(url, terminology, listing ? '' : query, controller.signal)
      .then((concepts) => {
        if (controller.signal.aborted) return;
        if (listing) setIsShort(concepts.length <= SHORT_LIST);
        setResults(listing && concepts.length > SHORT_LIST ? [] : concepts.slice(0, SHORT_LIST));
        setLoading(false);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setLoading(false);
        setResults([]);
        setSearchError(error instanceof Error ? error.message : String(error));
      });
  };

  const scheduleSearch = (query: string) => {
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => runSearch(query), 300);
  };

  const commitConcept = (concept: TerminologyConcept) => {
    onChange({ terminologyId: terminology.id, code: concept.code, version: concept.namespaceVersion, display: concept.display, ...(terminology.match ? { match: terminology.match } : {}) });
    onValidation(concept.code, null); // a search hit is already known-good - no separate validate() round-trip needed.
    setOpen(false);
    setResults([]);
  };

  const runValidateOnBlur = () => {
    setOpen(false);
    const policy = terminology.validationPolicy || 'required';
    const { code } = mapping;
    if (policy === 'none' || !code.trim()) { onValidation(code, null); return; }
    void fetchTerminologyValidate(url, terminology, code).then((outcome) => onValidation(code, CoreRuntime.terminologyCodeIssue(outcome, policy) ?? null));
  };

  const style = inputStyle(false, disabled);
  return (
    // minWidth: 0 - found live (2026-09-04): without it, a flex item's
    // default min-width:auto keeps it at its content's intrinsic width, so
    // this combobox (and the dropdown results list positioned relative to
    // it) never shrinks to fit the row - it and the trailing "Zuordnung
    // entfernen" button after it get pushed past the visible card edge,
    // making the remove button unreachable. Classic flexbox overflow
    // gotcha, not specific to this component's own width.
    <div ref={containerRef} style={{ position: 'relative', flex: '1 1 8rem', minWidth: 0 }}>
      <input
        // border-box: otherwise the padding covers the remove button beside it.
        style={{ ...style, padding: '0.4rem 0.6rem', boxSizing: 'border-box' }}
        type="text"
        data-part={`Code ${terminology.label || ''}`.trim()}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        disabled={disabled}
        value={mapping.code}
        placeholder={t('Code suchen oder eingeben …')}
        onFocus={() => { setOpen(true); if (!mapping.code.trim()) runSearch(''); }}
        onChange={(event) => {
          const code = event.target.value;
          onChange({ ...mapping, code, version: undefined, display: undefined });
          setOpen(true);
          setHighlighted(0);
          scheduleSearch(code);
        }}
        onBlur={runValidateOnBlur}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') { event.preventDefault(); setHighlighted((current) => Math.min(current + 1, results.length - 1)); }
          else if (event.key === 'ArrowUp') { event.preventDefault(); setHighlighted((current) => Math.max(current - 1, 0)); }
          else if (event.key === 'Enter') { const match = results[highlighted]; if (match) { event.preventDefault(); commitConcept(match); } }
          else if (event.key === 'Escape') setOpen(false);
        }}
      />
      {mapping.display && <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '0.15rem' }}>{mapping.display}{mapping.version ? ` · v${mapping.version}` : ''}</div>}
      {open && (
        <ul
          role="listbox"
          style={{ position: 'absolute', zIndex: 20, top: '100%', left: 0, right: 0, margin: '0.25rem 0 0', padding: '0.25rem', listStyle: 'none', background: 'white', border: '1px solid #cbd5e1', borderRadius: '6px', maxHeight: '14rem', overflowY: 'auto', boxShadow: '0 4px 12px rgba(15, 23, 42, 0.12)' }}
        >
          {loading && <li style={{ padding: '0.4rem 0.6rem', color: '#64748b', fontSize: '0.85rem' }}>{t('Suche …')}</li>}
          {!loading && searchError && <li style={{ padding: '0.4rem 0.6rem', color: searchError === TERMINOLOGY_MISSING ? '#64748b' : '#b91c1c', fontSize: '0.85rem' }}>{searchError}</li>}
          {!loading && !searchError && isShort === false && mapping.code.trim().length < 2 && <li style={{ padding: '0.4rem 0.6rem', color: '#64748b', fontSize: '0.85rem' }}>{t('Mindestens zwei Zeichen eingeben, Code oder Text.')}</li>}
          {!loading && !searchError && (isShort || mapping.code.trim().length >= 2) && results.length === 0 && <li style={{ padding: '0.4rem 0.6rem', color: '#64748b', fontSize: '0.85rem' }}>{t('Keine Treffer')}</li>}
          {!loading && !searchError && results.map((concept, index) => (
            <li
              key={`${concept.code}-${index}`}
              role="option"
              aria-selected={index === highlighted}
              onMouseDown={(event) => { event.preventDefault(); commitConcept(concept); }}
              onMouseEnter={() => setHighlighted(index)}
              style={{ padding: '0.4rem 0.6rem', borderRadius: '4px', cursor: 'pointer', background: index === highlighted ? '#eef2ff' : 'transparent' }}
            >
              <div style={{ fontWeight: 600 }}>{concept.code}</div>
              {concept.display && <div style={{ fontSize: '0.8rem', color: '#64748b' }}>{concept.display}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const FormRuntime = forwardRef<FormRuntimeHandle, FormRuntimeProps>(function FormRuntime({
  definition: givenDefinition,
  initialValues,
  stored,
  readOnly = false,
  busy = false,
  showSubmit = true,
  formElementId,
  submitLabel = t('Formular absenden'),
  patientId,
  ehrId,
  encounterId,
  sessionId,
  hiddenFieldIds = [],
  fieldLabelOverrides = {},
  runtimeContext,
  rendererOverrides = {},
  onValuesChange,
  onSubmit,
  mode = 'preview',
  showHeader = true,
  terminologyUrl = `${API_BASE_URL}/terminology`,
  chromeless = false,
  alwaysShowValidation = false,
}, ref) {
  const { renderers } = useFrontendPlugins();
  const effectiveRendererOverrides = useMemo(() => ({
    ...renderers,
    ...rendererOverrides
  }), [renderers, rendererOverrides]);

  const definition = useMemo(() => formInLanguage(givenDefinition, currentLanguage()), [givenDefinition]);
  const fields = useMemo(() => CoreRuntime.collectRuntimeFields(definition), [definition]);
  const groups = useMemo(() => CoreRuntime.collectRuntimeGroups(definition), [definition]);
  const groupById = useMemo(() => new Map(groups.map((group) => [group.id, group])), [groups]);
  const fieldById = useMemo(() => new Map(fields.map((field) => [field.id, field])), [fields]);
  const groupFields = useMemo(() => {
    const result: Record<string, string[]> = {};
    fields.forEach((field) => {
      if (!field.repeatableGroupId) return;
      result[field.repeatableGroupId] = [...(result[field.repeatableGroupId] || []), field.id];
    });
    return result;
  }, [fields]);
  const groupParents = useMemo(
    () => Object.fromEntries(groups.flatMap((group) => (group.parentGroupId ? [[group.id, group.parentGroupId]] : []))),
    [groups],
  );
  const initialRuntimeValues = useMemo(
    () => ({ ...CoreRuntime.createInitialRuntimeValues(definition, { defaults: !stored }), ...initialValues }),
    [definition, initialValues, stored],
  );
  // Finalizing a form must not restart its script, which may still be busy with that.
  const finalRef = useRef(stored === 'final');
  const [values, setValues] = useState<RuntimeValues>(initialRuntimeValues);
  const [submitted, setSubmitted] = useState(false);
  const [uiStates, setUiStates] = useState<Record<string, FormScriptUiState>>({});
  const [scriptErrors, setScriptErrors] = useState<Record<string, FormScriptFieldMessage>>({});
  // Async, server-side terminology-validate() results for codeMappings
  // entries (see the Terminologie-Server-Integration plan's section C/D and
  // TerminologyCodeInput just above). Kept by the code they are about (see
  // checkedCode), not by where it was entered: a row may be moved or removed
  // before or after the answer comes. `validation` looks up where it is now.
  const [codeIssues, setCodeIssues] = useState<Record<string, CodeIssue>>({});
  const setCodeIssue = (key: string, issue: CodeIssue | null) => setCodeIssues((current) => {
    if (issue) return { ...current, [key]: issue };
    if (!(key in current)) return current;
    const next = { ...current };
    delete next[key];
    return next;
  });
  const [toast, setToast] = useState<{ level: string; message: string } | null>(null);
  // Field in its row (see keyIn) -> how far the clinician has interacted with it, for the
  // validation-message visibility rule (see visibleIssues below): a
  // warning/info shows as soon as the field is 'changed'; a blocking error
  // waits for 'blurred' (or the existing `submitted` trigger). Bypassed
  // entirely when alwaysShowValidation is set (FormBuilder's Preview tab).
  const [touchedFields, setTouchedFields] = useState<Record<string, 'changed' | 'blurred'>>({});
  const markChanged = (key: string) => setTouchedFields((prev) => (prev[key] ? prev : { ...prev, [key]: 'changed' }));
  const markBlurred = (key: string) => setTouchedFields((prev) => (prev[key] === 'blurred' ? prev : { ...prev, [key]: 'blurred' }));
  // Which of the currently-set field values came from field(id).prefill(...)
  // rather than a clinician's own entry - drives the small provenance
  // badge next to a field. Keyed by field id; a field with no entry here
  // (or explicitly null) was set some other way. See
  // docs/features/aql-prefill.md.
  const [fieldProvenance, setFieldProvenance] = useState<Record<string, FormScriptFieldProvenance | null>>({});
  // Prefill attempts currently awaiting a clinician's decision (see
  // PrefillConflictDialog) - the Form Script's own field(id).prefill(...)
  // call is suspended until resolvePrefillConflicts() answers every one
  // of these by requestId.
  const [pendingPrefillConflicts, setPendingPrefillConflicts] = useState<PrefillConflictItem[]>([]);
  const instanceId = useId();
  const formElement = useRef<HTMLFormElement>(null);
  const valuesRef = useRef(values);
  const nonPersistedIdsRef = useRef(new Set<string>());
  const shownDefinitionRef = useRef(definition);
  const appliedInitialRef = useRef(initialRuntimeValues);
  // Stable per-row React keys for repeatable groups (P0.2 audit, 2026-09-05).
  // Rows themselves carry no identity beyond array position (neither
  // openEHR's own repeating-structural-node RM shape nor this app's
  // `values[groupId] = GroupRow[]` convention has one, and adding a real
  // `_id` field onto GroupRow would need stripping everywhere it's ever
  // serialized or exposed to Form Scripts). Keying each rendered row by
  // `${groupId}-${index}` (the previous approach) meant removing/reordering
  // any row but the last one reassigns every following row's React key to a
  // DIFFERENT row's data - React then reuses that DOM subtree's internal
  // state (any uncontrolled input's cursor position, an expanded/collapsed
  // accordion, in-flight terminology-search dropdown state, ...) for what
  // is now a different clinical entry. Purely a rendering-identity concern,
  // never touches `values` or goes anywhere near serialization - a parallel
  // array of generated keys, index-aligned with the CURRENT rows array and
  // kept in sync by every mutation (add/remove/duplicate/reorder) below.
  // An inner group has an array for each outer row, under that row's own key,
  // so the inner keys follow when the outer row moves.
  const rowKeysRef = useRef<Record<string, string[]>>({});
  const newRowKey = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).substr(2, 12));
  /** Lazily grows/shrinks a group's key array to match `count`, generating
   * a fresh key for any brand-new index (initial load/prefill/edit-mode
   * reload never goes through addRow/duplicateRow, so this is the only
   * place a group's very first key set gets created). Never shrinks by
   * removing from the middle itself - callers that remove/reorder a
   * specific row splice/move this array explicitly, in lockstep with the
   * matching `rows` mutation, before this ever gets a chance to just
   * truncate the tail. */
  const rowKeysFor = (groupId: string, count: number): string[] => {
    const current = rowKeysRef.current[groupId] || [];
    if (current.length === count) return current;
    const next = current.slice(0, count);
    while (next.length < count) next.push(newRowKey());
    rowKeysRef.current[groupId] = next;
    return next;
  };
  /** Splices out the key at `index` - must run before the next render's
   * `rowKeysFor` call for a row removal, or that call's own naive
   * length-mismatch handling (truncate the tail) would drop the wrong
   * row's key instead of the removed one's. */
  const removeRowKey = (groupId: string, index: number) => {
    const current = rowKeysRef.current[groupId] || [];
    rowKeysRef.current[groupId] = current.filter((_key, i) => i !== index);
  };
  /** Inserts a fresh key right after `index` - for a duplicated row landing
   * immediately below its source. */
  const insertRowKeyAfter = (groupId: string, index: number) => {
    const current = rowKeysRef.current[groupId] || [];
    const next = current.slice();
    next.splice(index + 1, 0, newRowKey());
    rowKeysRef.current[groupId] = next;
  };
  /** Swaps the keys at two indices - keeps each row's identity attached to
   * its own data when reordering, rather than a row's key silently
   * following its old array slot. */
  const swapRowKeys = (groupId: string, indexA: number, indexB: number) => {
    const current = (rowKeysRef.current[groupId] || []).slice();
    [current[indexA], current[indexB]] = [current[indexB], current[indexA]];
    rowKeysRef.current[groupId] = current;
  };
  const scriptClientRef = useRef<FormScriptClient | null>(null);
  const formScript = 'formScript' in definition ? definition.formScript : undefined;
  const scriptIds = useMemo(() => CoreRuntime.collectFormScriptSchemaIds(definition), [definition]);
  const requiredFieldIds = useMemo(
    () => fields.filter((field) => field.required).map((field) => field.id),
    [fields],
  );
  const savedFieldIds = useMemo(() => fields.filter((field) => field.binding).map((field) => field.id), [fields]);
  const scriptRuntimeContext = useMemo(() => ({
    ...(runtimeContext?.composition ? { composition: runtimeContext.composition } : {}),
    aql: runtimeContext?.aql || {},
  }), [runtimeContext]);

  const persistentValues = (): RuntimeValues => Object.fromEntries(
    Object.entries(valuesRef.current).filter(([id]) => !nonPersistedIdsRef.current.has(id)),
  ) as RuntimeValues;

  useEffect(() => {
    valuesRef.current = values;
  }, [values]);
  useEffect(() => {
    finalRef.current = stored === 'final';
  }, [stored]);

  useEffect(() => {
    // The first render already starts from these values. Setting them again
    // would drop what someone typed before this effect ran (slow devices).
    if (appliedInitialRef.current === initialRuntimeValues) return;
    appliedInitialRef.current = initialRuntimeValues;
    // Values a script computes only for display are not part of what the host
    // hands over. They stay until the script computes them anew.
    if (shownDefinitionRef.current !== definition) nonPersistedIdsRef.current.clear();
    shownDefinitionRef.current = definition;
    const next = { ...initialRuntimeValues };
    nonPersistedIdsRef.current.forEach((id) => { next[id] = valuesRef.current[id]; });
    setValues(next);
    valuesRef.current = next;
    scriptClientRef.current?.syncValues(initialRuntimeValues, 'load', true, stored === 'final');
    setSubmitted(false);
    setScriptErrors({});
  }, [definition, initialRuntimeValues, stored]);

  useEffect(() => {
    onValuesChange?.(Object.fromEntries(
      Object.entries(values).filter(([id]) => !nonPersistedIdsRef.current.has(id)),
    ) as RuntimeValues);
  }, [onValuesChange, values]);

  useEffect(() => {
    if (!formScript?.compiled.trim()) return;
    setUiStates({});
    setScriptErrors({});
    const client = new FormScriptClient({
      formId: definition.id,
      compiled: formScript.compiled,
      values: valuesRef.current,
      ids: scriptIds,
      groupFields,
      groupParents,
      savedFields: savedFieldIds,
      stored: finalRef.current,
      requiredFields: requiredFieldIds,
      context: {
        formId: definition.id,
        formVersion: definition.version,
        templateId: definition.sourceTemplates?.[0]?.id,
        patientId,
        ehrId,
        encounterId,
        sessionId,
        locale: definition.settings?.defaultLocale || 'de-DE',
        mode,
        user: { roles: [] },
        ...scriptRuntimeContext,
      },
      sessionId,
      runtimeFunctions: runtimeContext?.codeFunctions || [],
      onSetValue: (id, value, persist, provenance) => {
        if (persist) nonPersistedIdsRef.current.delete(id);
        else nonPersistedIdsRef.current.add(id);
        setValues((previous) => {
          const next = { ...previous, [id]: value as never };
          valuesRef.current = next;
          return next;
        });
        setFieldProvenance((previous) => (previous[id] === provenance ? previous : { ...previous, [id]: provenance }));
      },
      onUpdateValues: (nextValues, persist) => {
        Object.keys(nextValues).forEach((id) => {
          if (persist) nonPersistedIdsRef.current.delete(id);
          else nonPersistedIdsRef.current.add(id);
        });
        setValues((previous) => {
          const next = { ...previous, ...nextValues };
          valuesRef.current = next;
          return next;
        });
      },
      onValidationErrors: setScriptErrors,
      onUiState: (kind, id, state) => {
        const key = `${kind}:${id}`;
        setUiStates((previous) => ({
          ...previous,
          [key]: { ...previous[key], ...state },
        }));
      },
      onToast: (level, message) => setToast({ level, message }),
      onPrefillConflict: (conflict: FormScriptPrefillConflict) => {
        setPendingPrefillConflicts((previous) => [...previous, {
          requestId: conflict.requestId,
          fieldId: conflict.fieldId,
          fieldLabel: fieldById.get(conflict.fieldId)?.label,
          currentValue: conflict.currentValue,
          prefillValue: conflict.prefillValue,
        }]);
      },
    });
    scriptClientRef.current = client;
    void client.ready()
      .then(async () => {
        const before = await client.runLifecycle('beforeLoad', valuesRef.current);
        if (!before.cancelled) await client.runLifecycle('afterLoad', valuesRef.current);
      })
      .catch((error: Error) => {
        // AbortError means this client was torn down (cleanup below) before
        // ready/beforeLoad/afterLoad finished - most commonly React
        // StrictMode's dev-mode mount/cleanup/mount replay, or a fast
        // real unmount. That's expected teardown, not a script failure, so
        // there's nothing to tell the user about.
        if (error?.name === 'AbortError') return;
        setToast({ level: 'error', message: error.message });
      });

    return () => {
      if (scriptClientRef.current === client) scriptClientRef.current = null;
      // Any conflict this client raised is now unanswerable (its worker is
      // gone) - drop it rather than leave a dialog open referencing a dead
      // requestId.
      setPendingPrefillConflicts([]);
      void client.destroy(valuesRef.current);
    };
  }, [
    definition.id,
    definition.settings?.defaultLocale,
    definition.sourceTemplates,
    definition.version,
    encounterId,
    ehrId,
    formScript?.compiled,
    groupFields,
    groupParents,
    mode,
    patientId,
    sessionId,
    requiredFieldIds,
    savedFieldIds,
    scriptIds,
    scriptRuntimeContext,
  ]);

  const resolvePrefillConflicts = (resolutions: Array<{ requestId: string; apply: boolean }>) => {
    resolutions.forEach(({ requestId, apply }) => scriptClientRef.current?.resolvePrefillConflict(requestId, apply));
    const resolvedIds = new Set(resolutions.map((item) => item.requestId));
    setPendingPrefillConflicts((previous) => previous.filter((item) => !resolvedIds.has(item.requestId)));
  };

  useImperativeHandle(ref, () => ({
    runLifecycle: async (name) => (
      scriptClientRef.current?.runLifecycle(name, valuesRef.current) || { cancelled: false }
    ),
    applyValues: (nextValues, source = 'load', emitChanges = true) => {
      Object.keys(nextValues).forEach((id) => nonPersistedIdsRef.current.delete(id));
      setValues((previous) => {
        const next = { ...previous, ...nextValues };
        valuesRef.current = next;
        return next;
      });
      scriptClientRef.current?.syncValues(nextValues, source, emitChanges);
    },
    getValues: persistentValues,
    check,
  }));

  // Mandatory always, or since the part of the template around it is in use.
  const requiredNow = useMemo(() => CoreRuntime.requiredInStartedParts(definition, values), [definition, values]);
  const isRequired = (field: RuntimeFieldDescriptor, path: string) => field.required || requiredNow.has(path);

  const validation = useMemo(() => {
    const base = CoreRuntime.validateRuntimeValues(definition, values);
    const issues = base.issues.filter((issue) => {
      const fieldId = fieldIdFromIssuePath(issue.path);
      const dynamic = uiStates[`fields:${fieldId}`];
      if (dynamic?.visible === false) return false;
      if (issue.code === 'required' && dynamic?.required === false) return false;
      if (issue.code === 'option' && dynamic?.options) return false;
      return true;
    });

    /** Every value of a field with its path, one for each row it is in. */
    const placesOf = (field: RuntimeFieldDescriptor): Array<{ value: unknown; path: string }> => (field.repeatableGroupId
      ? everyRow(values, field.repeatableGroupId, groupParents).map(({ row, path }) => ({ value: row[field.id], path: `${path}.${field.id}` }))
      : [{ value: values[field.id], path: field.id }]);

    fields.forEach((field) => {
      const dynamic = uiStates[`fields:${field.id}`];
      placesOf(field).forEach(({ value, path }) => {
        if (
          dynamic?.required === true
          && dynamic.visible !== false
          && isEmpty(value)
          && !issues.some((issue) => issue.path === path && issue.code === 'required')
        ) {
          issues.push({
            path,
            code: 'required',
            message: t('{label} ist ein Pflichtfeld.', { label: dynamic.label || field.label }),
          });
        }
        if (dynamic?.options && !isEmpty(value)) {
          const selected = Array.isArray(value) ? value : [value];
          if (selected.some((item) => (
            typeof item !== 'string'
            || !dynamic.options?.some((option) => option.value === item)
          ))) {
            issues.push({
              path,
              code: 'option',
              message: t('{label}: Diese Auswahl gibt es hier nicht.', { label: dynamic.label || field.label }),
            });
          }
        }
      });
    });

    Object.entries(scriptErrors).forEach(([path, entry]) => {
      // code: 'script' (not the generic 'type') so a Form Script business
      // rule is distinguishable from an RM-type/shape problem wherever
      // issues are inspected later (Live-JSON debug view, backend logs).
      issues.push({ path, code: 'script', message: entry.message, severity: entry.severity, source: entry.source });
    });
    // A field that is not shown right now has nothing to correct, and the server does not check it either.
    const shown = (field: RuntimeFieldDescriptor) => CoreRuntime.isRuntimeFieldVisible(field, values) && uiStates[`fields:${field.id}`]?.visible !== false;
    fields.filter((field) => field.codeMappings?.enabled && shown(field)).forEach((field) => placesOf(field).forEach(({ value, path }) => {
      const entries = Array.isArray(value) ? value.map((entry, index) => ({ entry, path: `${path}[${index}]` })) : [{ entry: value, path }];
      entries.forEach(({ entry, path: entryPath }) => mappingsOf(entry).forEach((mapping, index) => {
        const issue = codeIssues[checkedCode(field.id, mapping.terminologyId, mapping.code)];
        if (issue) issues.push({ path: `${entryPath}[${index}]`, code: 'mapping-invalid', ...issue, source: 'server' });
      }));
    }));
    // Mirrors CoreRuntime.validateRuntimeValues's own `valid` computation
    // (form-runtime/index.ts) - only isBlockingIssue(...) issues block.
    // `issues.length === 0` here would have made a form with nothing but
    // warnings (e.g. a DV_QUANTITY precision warning, or a script
    // validate() returning severity: 'warning') incorrectly unsubmittable.
    const valid = !issues.some(isBlockingIssue);
    return { valid, issues };
  }, [definition, fields, groupParents, scriptErrors, codeIssues, uiStates, values]);

  const update = (id: string, value: unknown) => {
    nonPersistedIdsRef.current.delete(id);
    setValues((previous) => {
      const previousValue = previous[id];
      if (Object.is(previousValue, value)) return previous;
      const next = { ...previous, [id]: value as never };
      valuesRef.current = next;
      scriptClientRef.current?.dispatchChange(id, value, previousValue, 'user');
      return next;
    });
  };

  const updateGroupField = (
    { groupId, index, steps }: GroupContext,
    fieldId: string,
    value: unknown,
  ) => {
    const outer = steps.slice(0, -1);
    nonPersistedIdsRef.current.delete(steps[0].groupId);
    setValues((previous) => {
      const rows = rowsIn(previous, outer, groupId);
      const row = rows[index];
      if (!row) return previous;
      const previousValue = row[fieldId];
      if (Object.is(previousValue, value)) return previous;
      const nextRows = rows.map((item, itemIndex) => (
        itemIndex === index ? { ...item, [fieldId]: value } : item
      ));
      const next = withRows(previous, outer, groupId, nextRows);
      valuesRef.current = next;
      scriptClientRef.current?.dispatchGroupChange(
        groupId,
        index,
        fieldId,
        value,
        previousValue,
        'user',
        outer,
      );
      return next;
    });
  };

  const replaceGroupRows = (
    outer: RowStep[],
    groupId: string,
    nextRows: GroupRow[],
    action?: { type: 'add'; index: number; item: GroupRow } | { type: 'remove'; index: number; item: GroupRow },
  ) => {
    const topId = outer[0]?.groupId ?? groupId;
    nonPersistedIdsRef.current.delete(topId);
    setValues((previous) => {
      const next = withRows(previous, outer, groupId, nextRows);
      valuesRef.current = next;
      if (action?.type === 'add') scriptClientRef.current?.addGroupItem(groupId, action.index, action.item, outer);
      if (action?.type === 'remove') scriptClientRef.current?.removeGroupItem(groupId, action.index, action.item, outer);
      if (!action) scriptClientRef.current?.syncValues({ [topId]: next[topId] }, 'user', false);
      return next;
    });
  };

  /** A field or group in its row, wherever that row is moved. */
  const keyIn = (id: string, groupContext?: GroupContext) => (groupContext ? `${groupContext.rowKey}/${id}` : id);

  const issuesFor = (id: string, groupContext?: GroupContext) => {
    const path = pathIn(groupContext?.steps ?? [], id);
    return validation.issues.filter((issue) => issue.path === path || issue.path.startsWith(`${path}[`));
  };

  const fieldInput = (
    field: RuntimeFieldDescriptor,
    node: FormElementLayout,
    value: unknown,
    onChange: (next: unknown) => void,
    issues?: RuntimeValidationIssue[],
    inputName = field.id,
  ): ReactNode => {
    const dynamic = uiStates[`fields:${field.id}`];
    const disabled = readOnly || dynamic?.enabled === false || dynamic?.readonly === true || field.readOnly;
    // A missing severity has always meant "blocking" (see isBlockingIssue,
    // packages/core/form-runtime) - kept identical here so a plain error
    // (no severity set) still counts.
    const error = issues?.find(isBlockingIssue);
    const override = effectiveRendererOverrides[field.type] || effectiveRendererOverrides[node.uiElement || ''];
    if (override) return override({ field, node, value, error, issues, disabled, onChange });
    const invalid = Boolean(error);
    const style = {
      width: '100%',
      boxSizing: 'border-box' as const,
      padding: '0.55rem 0.7rem',
      border: `1px solid ${invalid ? '#dc2626' : '#cbd5e1'}`,
      borderRadius: '6px',
      background: disabled ? '#f8fafc' : 'white',
    };
    const eventValue = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
      const nextValue = event.target.type === 'number' && event.target.value !== ''
        ? Number(event.target.value)
        : event.target.value;
      onChange(nextValue);
    };

    const yesNo = field.semanticType === 'DV_BOOLEAN';
    if (node.uiElement === 'Checkboxes' && field.options.length > 0) {
      // Yes and no exclude each other, but the answer can be taken back.
      const selected = yesNo ? [String(CoreRuntime.yesNoValue(value))] : Array.isArray(value) ? value : [];
      const toggle = (option: string, checked: boolean) => {
        if (yesNo) onChange(checked ? option : null);
        else onChange(checked ? [...selected, option] : selected.filter((item) => item !== option));
      };
      return <div style={{ display: 'grid', gap: '0.4rem' }}>{field.options.map((option) => <label key={option.value} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}><input type="checkbox" disabled={disabled} checked={selected.includes(option.value)} onChange={(event) => toggle(option.value, event.target.checked)} />{option.text}</label>)}</div>;
    }
    if (node.uiElement === 'RadioButtons' && field.options.length > 0) {
      return <div style={{ display: 'grid', gap: '0.4rem' }}>{field.options.map((option) => <label key={option.value} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}><input type="radio" name={inputName} disabled={disabled} checked={(yesNo ? String(CoreRuntime.yesNoValue(value)) : value) === option.value} onChange={() => onChange(option.value)} />{option.text}</label>)}</div>;
    }
    // "DV_CODED_TEXT + DV_TEXT -> Coded Choice + 'Other / free text'"
    // (architecture doc section 19) - only meaningful, and only ever set as
    // a default, on a field the constraint model flagged allowFreeText, but
    // rendered here regardless of that flag (a designer can pick this
    // uiElement by hand too) since the widget itself degrades gracefully -
    // see CodedWithOtherInput.
    if (node.uiElement === 'CodedWithOther') {
      return <CodedWithOtherInput field={field} value={value} disabled={disabled} invalid={invalid} inputName={inputName} onChange={onChange} />;
    }
    // "DV_CODED_TEXT + große/externe Terminologie -> Search / Autocomplete"
    // - see AutocompleteInput for the no-enumerable-options degradation.
    if (node.uiElement === 'Autocomplete') {
      return <AutocompleteInput field={field} value={value} disabled={disabled} invalid={invalid} onChange={onChange} />;
    }
    const multiline = CoreRuntime.isMultilineText(node);
    const textArea = (text: unknown, onText: (event: ChangeEvent<HTMLTextAreaElement>) => void) => <textarea style={{ ...style, minHeight: '7rem', resize: 'vertical' }} autoComplete="off" disabled={disabled} value={String(text ?? '')} placeholder={node.placeholder || ''} onChange={onText} />;
    if (multiline && !field.codeMappings?.enabled) return textArea(value, eventValue);
    if (node.uiElement === 'Dropdown' || node.type === 'input-select' || node.type === 'input-ordinal') {
      const selectedValue = Array.isArray(value) ? value.map(String) : String(value ?? '');
      return <select style={style} disabled={disabled} multiple={Array.isArray(value)} value={selectedValue} onChange={(event) => onChange(event.target.multiple ? Array.from(event.target.selectedOptions, (option) => option.value) : event.target.value)}><option value="">{t('Bitte auswählen')}</option>{field.options.map((option) => <option key={option.value} value={option.value}>{option.text}</option>)}</select>;
    }
    if (node.type === 'input-boolean' || node.uiElement === 'Checkbox') return <label style={{ display: 'flex', gap: '0.55rem', alignItems: 'center' }}><input type="checkbox" disabled={disabled} checked={value === true} onChange={(event) => onChange(event.target.checked)} />{t('Ja')}</label>;
    if (node.type === 'input-quantity') {
      const quantity = value && typeof value === 'object' ? value as Record<string, unknown> : {};
      return <div style={{ display: 'flex', gap: '0.5rem' }}><input style={{ ...style, flex: 1 }} type="number" disabled={disabled} value={String(quantity.magnitude ?? '')} onChange={(event) => onChange({ ...quantity, magnitude: event.target.value === '' ? null : Number(event.target.value) })} />{field.unitOptions.length > 0 ? <select data-part={t('Einheit')} style={{ ...style, maxWidth: '10rem' }} disabled={disabled} value={String(quantity.unit || '')} onChange={(event) => onChange({ ...quantity, unit: event.target.value })}><option value="">{t('Einheit')}</option>{field.unitOptions.map((option) => <option key={option.unit} value={option.unit}>{option.unit}</option>)}</select> : null}</div>;
    }
    if (node.type === 'input-proportion') {
      // DV_PROPORTION runtime value: {numerator, denominator?} - mirrors
      // input-quantity's {magnitude, unit} shape just above. Widget UX
      // decision (2026-09-02): for the common 'percent'/'unitary' kinds the
      // denominator is fixed by the archetype (100 / 1) and never shown -
      // one plain number field, exactly like input-number. Every other
      // kind ('ratio'/'fraction'/'integer_fraction', or no proportionType
      // at all, i.e. genuinely unconstrained) shows numerator AND
      // denominator side by side, since both vary. The denominator itself
      // is filled in server-side (setFlatValue/buildLeafDvValue) when
      // implied, not by this widget - so the single-field case's onChange
      // only ever touches `numerator`.
      const proportion = value && typeof value === 'object' ? value as Record<string, unknown> : {};
      const impliedDenominator = field.proportionType === 'unitary' || field.proportionType === 'percent';
      if (impliedDenominator) {
        return (
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
            <input style={{ ...style, flex: 1 }} type="number" disabled={disabled} value={String(proportion.numerator ?? '')} onChange={(event) => onChange(event.target.value === '' ? null : { numerator: Number(event.target.value) })} />
            {field.proportionType === 'percent' ? <span style={{ color: '#64748b', fontSize: '0.85rem' }}>%</span> : null}
          </div>
        );
      }
      return (
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input style={{ ...style, flex: 1 }} type="number" disabled={disabled} placeholder={t('Zähler')} value={String(proportion.numerator ?? '')} onChange={(event) => onChange({ ...proportion, numerator: event.target.value === '' ? null : Number(event.target.value) })} />
          <span style={{ color: '#94a3b8' }}>/</span>
          <input style={{ ...style, flex: 1 }} type="number" disabled={disabled} placeholder={t('Nenner')} value={String(proportion.denominator ?? '')} onChange={(event) => onChange({ ...proportion, denominator: event.target.value === '' ? null : Number(event.target.value) })} />
        </div>
      );
    }
    if (node.type === 'input-interval') {
      // DV_INTERVAL<DV_QUANTITY> runtime value: {lower?: {magnitude, unit},
      // upper?: {magnitude, unit}} - two input-quantity-shaped bounds
      // sharing one unit picker (real archetype ranges - a dose range, an
      // administration-duration range - always bound the same physical
      // quantity on both ends; per-bound units are still stored correctly
      // if a script/import ever sets them differently, this control just
      // never needs to offer that). Was a total gap before this - see
      // canonicalComposition.ts's DV_INTERVAL<DV_QUANTITY> branch for the
      // full writeup (P0.1 audit, 2026-09-05).
      const interval = value && typeof value === 'object' ? value as Record<string, unknown> : {};
      const lower = interval.lower && typeof interval.lower === 'object' ? interval.lower as Record<string, unknown> : {};
      const upper = interval.upper && typeof interval.upper === 'object' ? interval.upper as Record<string, unknown> : {};
      const unit = String(lower.unit || upper.unit || '');
      const setBound = (bound: 'lower' | 'upper', patch: Record<string, unknown>) => {
        const current = bound === 'lower' ? lower : upper;
        onChange({ ...interval, [bound]: { ...current, ...patch } });
      };
      return (
        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input style={{ ...style, flex: 1 }} type="number" placeholder={t('von')} disabled={disabled} value={String(lower.magnitude ?? '')} onChange={(event) => setBound('lower', { magnitude: event.target.value === '' ? null : Number(event.target.value), unit: lower.unit ?? unit })} />
          <span style={{ color: '#94a3b8' }}>–</span>
          <input style={{ ...style, flex: 1 }} type="number" placeholder={t('bis')} disabled={disabled} value={String(upper.magnitude ?? '')} onChange={(event) => setBound('upper', { magnitude: event.target.value === '' ? null : Number(event.target.value), unit: upper.unit ?? unit })} />
          {field.unitOptions.length > 0 ? (
            <select
              data-part={t('Einheit')}
              style={{ ...style, maxWidth: '10rem' }}
              disabled={disabled}
              value={unit}
              // Always writes the unit to both bounds, even one still empty
              // of a magnitude (mirrors input-quantity's own unconditional
              // {...quantity, unit} above) - a bound picking up a unit with
              // no magnitude yet is what makes "select the unit first, then
              // type both numbers" work; that half-filled state is a normal
              // mid-entry moment, not itself invalid (validateIntervalBound
              // only flags a bound that HAS a magnitude with no matching
              // unit, or vice versa with content already present).
              onChange={(event) => onChange({ lower: { ...lower, unit: event.target.value }, upper: { ...upper, unit: event.target.value } })}
            >
              <option value="">{t('Einheit')}</option>
              {field.unitOptions.map((option) => <option key={option.unit} value={option.unit}>{option.unit}</option>)}
            </select>
          ) : null}
        </div>
      );
    }
    if (node.type === 'input-identifier') {
      // DV_IDENTIFIER runtime value: {id, issuer?, assigner?, type?} - id is
      // the only RM-mandatory attribute (1..1, "not id.is_empty"), the rest
      // are each 0..1 free text. A reloaded id-only value comes back as a
      // bare string, not `{id: ...}` (see openehr-engine's readFlatValue -
      // this same rmType is also used, unchanged, by a pre-existing plain
      // input-text field elsewhere, so the wire format only grows an object
      // shape once issuer/assigner/type actually have content), so both
      // shapes are normalized here on read. Was a total Designer gap before
      // this (P0.1 audit, 2026-09-05) - a DV_IDENTIFIER field could only
      // ever be entered as bare free text, with no way to supply issuer/
      // assigner/type even though the write/read pipeline already fully
      // supported them.
      const identifier = typeof value === 'string' ? { id: value } : (value && typeof value === 'object' ? value as Record<string, unknown> : {});
      const setPart = (part: 'id' | 'issuer' | 'assigner' | 'type', partValue: string) => {
        const next = { ...identifier, [part]: partValue === '' ? undefined : partValue };
        onChange(next);
      };
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
          <input style={style} type="text" placeholder="ID" disabled={disabled} value={String(identifier.id ?? '')} onChange={(event) => setPart('id', event.target.value)} />
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input style={{ ...style, flex: 1 }} type="text" placeholder={t('Aussteller (issuer)')} disabled={disabled} value={String(identifier.issuer ?? '')} onChange={(event) => setPart('issuer', event.target.value)} />
            <input style={{ ...style, flex: 1 }} type="text" placeholder={t('Vergebende Stelle (assigner)')} disabled={disabled} value={String(identifier.assigner ?? '')} onChange={(event) => setPart('assigner', event.target.value)} />
            <input style={{ ...style, flex: 1 }} type="text" placeholder={t('Typ')} disabled={disabled} value={String(identifier.type ?? '')} onChange={(event) => setPart('type', event.target.value)} />
          </div>
        </div>
      );
    }
    if (node.uiElement === 'Range' || node.type === 'input-range') return <input style={style} type="range" disabled={disabled} min={node.min_value ?? field.validation?.min ?? 0} max={node.max_value ?? field.validation?.max ?? 100} step={node.step ?? 1} value={Number(value ?? node.min_value ?? 0)} onChange={(event) => onChange(Number(event.target.value))} />;
    if (field.codeMappings?.enabled) {
      // {value, mappings?} (core.CodeMappedTextValue) instead of a plain
      // string - the text field itself is untouched, mappings render as
      // extra rows below it. Terminology is always designer-configured
      // (field.codeMappings.terminologies) - the clinician only ever
      // types/edits the code itself, per "Katalog hidden": no visible
      // terminology browser, just a code entry per configured terminology.
      const text = (value && typeof value === 'object' && !Array.isArray(value)) ? (value as { value?: unknown }).value : value;
      const mappings = mappingsOf(value);
      const terminologies = field.codeMappings.terminologies;
      const commitText = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ value: event.target.value, ...(mappings.length > 0 ? { mappings } : {}) });
      const commitMappings = (next: typeof mappings) => onChange({ value: text, ...(next.length > 0 ? { mappings: next } : {}) });
      const canAddMore = terminologies.length > 0 && (field.codeMappings.allowMultiple !== false || mappings.length === 0);
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          {multiline ? textArea(text, commitText) : <input style={style} type={inputType(node)} autoComplete="off" disabled={disabled} value={String(text ?? '')} placeholder={node.placeholder || ''} onChange={commitText} />}
          {mappings.map((mapping, index) => {
            const terminology = terminologies.find((candidate) => candidate.id === mapping.terminologyId);
            return (
              <div key={index} style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem 0.4rem', alignItems: 'center', paddingLeft: '0.6rem', borderLeft: '2px solid #e2e8f0' }}>
                {terminologies.length > 1 ? (
                  <select data-part={t('Codesystem')} disabled={disabled} value={mapping.terminologyId} onChange={(event) => commitMappings(mappings.map((item, i) => i === index ? { terminologyId: event.target.value, code: item.code, match: terminologies.find((candidate) => candidate.id === event.target.value)?.match } : item))} style={{ ...style, width: 'auto', flexShrink: 0, padding: '0.4rem 0.5rem' }}>
                    {terminologies.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
                  </select>
                ) : (
                  <span style={{ fontSize: '0.78rem', color: '#64748b', flexShrink: 0, minWidth: '6rem' }}>{terminology?.label || mapping.terminologyId}</span>
                )}
                {terminology?.providerId ? (
                  <TerminologyCodeInput
                    url={terminologyUrl}
                    terminology={terminology}
                    mapping={mapping}
                    disabled={disabled}
                    // A code picked first also names the entry; typed text is never replaced.
                    onChange={(next) => onChange({ value: text || next.display || text, mappings: mappings.map((item, i) => i === index ? next : item) })}
                    onValidation={(code, issue) => setCodeIssue(checkedCode(field.id, terminology.id, code), issue)}
                  />
                ) : (
                  <input style={{ ...style, flex: '1 1 8rem', minWidth: 0, padding: '0.4rem 0.6rem' }} type="text" autoComplete="off" disabled={disabled} value={mapping.code} placeholder="Code" onChange={(event) => commitMappings(mappings.map((item, i) => i === index ? { ...item, code: event.target.value } : item))} />
                )}
                <button type="button" disabled={disabled} title={t('Zuordnung entfernen')} onClick={() => commitMappings(mappings.filter((_item, i) => i !== index))} style={{ border: 0, background: 'transparent', color: '#64748b', cursor: 'pointer', padding: '0.3rem' }}>×</button>
              </div>
            );
          })}
          {!disabled && canAddMore && (
            <button type="button" onClick={() => commitMappings([...mappings, { terminologyId: terminologies[0].id, code: '', ...(terminologies[0].match ? { match: terminologies[0].match } : {}) }])} style={{ alignSelf: 'flex-start', border: '1px dashed #94a3b8', background: 'transparent', borderRadius: '6px', padding: '0.3rem 0.7rem', color: '#475569', cursor: 'pointer', fontSize: '0.78rem' }}>
              {t('+ Code hinzufügen')}
            </button>
          )}
        </div>
      );
    }
    const shown = dateInputValue(inputType(node), value);
    return <>
      <input style={style} type={inputType(node)} autoComplete="off" disabled={disabled} value={shown.value} placeholder={node.placeholder || ''} onChange={eventValue} />
      {shown.stored && <div style={{ marginTop: '0.25rem', fontSize: '0.8rem', color: '#64748b' }}>{t('Gespeichert:')} {shown.stored}</div>}
    </>;
  };

  // `compact`: table display mode's own cell rendering (P0.2 audit,
  // 2026-09-05) - the label/help-text block is dropped (the column header
  // already carries the label) and the whole field gets a tight wrapper
  // instead of the card layout's `marginBottom: '1.15rem'` block. Every
  // other behavior (repeatable sub-fields, issues, provenance) is
  // unchanged - a table cell is still a full field, just without its own
  // heading.
  const renderField = (node: FormElementLayout, groupContext?: GroupContext, compact = false): ReactNode => {
    const id = idOf(node);
    if (!id) return null;
    const field = fieldById.get(id);
    const dynamic = uiStates[`fields:${id}`];
    const basePath = pathIn(groupContext?.steps ?? [], id);
    const touchKey = keyIn(id, groupContext);
    if (!field || field.alwaysHidden || (!isRequired(field, basePath) && hiddenFieldIds.includes(id)) || !CoreRuntime.isRuntimeFieldVisible(field, values) || dynamic?.visible === false) return null;
    const effectiveField: RuntimeFieldDescriptor = {
      ...field,
      label: dynamic?.label || fieldLabelOverrides[id] || field.label,
      description: dynamic?.helpText || field.description,
      required: dynamic?.required ?? isRequired(field, basePath),
      readOnly: groupContext?.disabled || dynamic?.readonly || field.readOnly,
      options: dynamic?.options?.map((option) => ({ value: option.value, text: option.label })) || field.options,
    };
    const effectiveNode = { ...node, placeholder: dynamic?.placeholder || node.placeholder };
    const nodeIssues = issuesFor(id, groupContext);
    const fieldValue = groupContext ? groupContext.row[id] : values[id];
    const commit = (next: unknown) => {
      if (groupContext) updateGroupField(groupContext, id, next);
      else update(id, next);
    };

    const renderSingle = (value: unknown, index?: number) => {
      const issuesForValue = index === undefined
        ? nodeIssues
        : nodeIssues.filter((issue) => issue.path === `${basePath}[${index}]`);
      const key = index === undefined ? id : `${id}-${index}`;
      return (
        <div key={key} style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start' }}>
          <div
            style={{ flex: 1 }}
            onFocus={() => scriptClientRef.current?.uiEvent(id, 'focus')}
            onBlur={() => { scriptClientRef.current?.uiEvent(id, 'blur'); markBlurred(touchKey); }}
          >
            {fieldInput(effectiveField, effectiveNode, value, (next) => {
              markChanged(touchKey);
              if (index === undefined) {
                commit(next);
                return;
              }
              const list = Array.isArray(fieldValue) ? [...fieldValue] : [];
              list[index] = next;
              commit(list);
            }, issuesForValue, [id, ...(groupContext?.steps ?? []).map((step) => step.index)].join('-'))}
          </div>
          {index !== undefined && <button type="button" disabled={readOnly || groupContext?.disabled} onClick={() => commit((Array.isArray(fieldValue) ? fieldValue : []).filter((_item, itemIndex) => itemIndex !== index))} style={{ border: 0, background: 'transparent', color: '#64748b', cursor: 'pointer', padding: '0.5rem' }}>×</button>}
        </div>
      );
    };

    // Visibility gating: alwaysShowValidation (FormBuilder's Preview tab)
    // bypasses this entirely - the designer is deliberately testing rules.
    // Otherwise: a non-blocking warning/info shows as soon as the field is
    // touched (changed is enough, no blur needed) so a designer-authored
    // hint appears while the clinician is still typing; a blocking error
    // waits for blur (finished editing this field) or the first submit
    // attempt, so a freshly-opened form isn't immediately loud with
    // "required" on every empty field.
    const touchState = touchedFields[touchKey];
    const visibleIssues = alwaysShowValidation
      ? nodeIssues
      : nodeIssues.filter((issue) => (isBlockingIssue(issue) ? touchState === 'blurred' || submitted : touchState !== undefined));
    const issueTone = (issue: RuntimeValidationIssue) => (
      isBlockingIssue(issue)
        ? { color: '#b91c1c', background: '#fee2e2', border: '#fecaca' }
        : { color: '#b45309', background: '#fef3c7', border: '#fde68a' }
    );

    const repeated = field.repeatable ? (Array.isArray(fieldValue) ? fieldValue : []) : [];
    const displayValues = field.repeatable && repeated.length === 0 && field.repeatMin > 0
      ? Array.from({ length: field.repeatMin }, () => undefined)
      : repeated;

    const thisFieldProvenance = groupContext ? undefined : fieldProvenance[id];
    // The same form may be on the page twice, every id only once. A control
    // keeps its id when its row moves, so the id must not contain the position.
    const domId = [instanceId, groupContext?.rowKey, id].filter(Boolean).join('-').replace(/\s+/g, '_');
    const body = (
      <FieldBody id={domId} label={compact ? `${effectiveField.label}${groupContext ? t(', Zeile {index}', { index: groupContext.index + 1 }) : ''}` : undefined}
        description={!compact && Boolean(effectiveField.description)} issues={visibleIssues.length > 0} invalid={visibleIssues.some(isBlockingIssue)} required={effectiveField.required}>
        {effectiveField.repeatable ? <>{displayValues.map((item, index) => renderSingle(item, index))}<button type="button" disabled={readOnly || groupContext?.disabled || (effectiveField.repeatMax !== -1 && repeated.length >= effectiveField.repeatMax)} onClick={() => commit([...repeated, undefined])} style={{ border: '1px dashed #94a3b8', background: 'transparent', borderRadius: '6px', padding: '0.45rem 0.75rem', color: '#475569', cursor: 'pointer' }}>+ {effectiveField.label}</button></> : renderSingle(fieldValue)}
        {visibleIssues.length > 0 && (
          <div id={`${domId}-issues`} style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', marginTop: '0.35rem' }}>
            {visibleIssues.map((issue, index) => {
              const tone = issueTone(issue);
              return (
                <div
                  key={`${issue.path}-${issue.code}-${index}`}
                  style={{
                    display: 'flex', alignItems: 'flex-start', gap: '0.35rem',
                    fontSize: '0.8rem', color: tone.color, background: tone.background,
                    border: `1px solid ${tone.border}`, borderRadius: '5px', padding: '0.3rem 0.55rem',
                  }}
                >
                  <span aria-hidden="true">{isBlockingIssue(issue) ? '⨯' : '⚠'}</span>
                  <span>{issue.message}</span>
                </div>
              );
            })}
          </div>
        )}
      </FieldBody>
    );
    if (compact) return <div key={id}>{body}</div>;
    return (
      <div key={id} style={{ marginBottom: '1.15rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
          <label id={`${domId}-label`} style={{ fontWeight: 600, margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span>
              {effectiveField.label}
              {effectiveField.required && <span aria-hidden="true" style={{ color: '#dc2626' }}> *</span>}
            </span>
            {thisFieldProvenance && (
              <span
                title={thisFieldProvenance.timestamp ? t('Aus AQL geladen: {value}', { value: new Date(thisFieldProvenance.timestamp).toLocaleString(currentLocale()) }) : t('Aus AQL geladen')}
                style={{ fontSize: '0.72rem', fontWeight: 500, color: '#2563eb', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '999px', padding: '0.05rem 0.55rem' }}
              >
                ⤓ {thisFieldProvenance.source}{thisFieldProvenance.timestamp ? ` · ${new Date(thisFieldProvenance.timestamp).toLocaleTimeString(currentLocale(), { hour: '2-digit', minute: '2-digit' })}` : ''}
              </span>
            )}
          </label>
          <ExtensionSlot name="form:field:actions" context={{ fieldId: id, groupId: groupContext?.groupId, rowIndex: groupContext?.index, readOnly }} />
        </div>
        {effectiveField.description && <div id={`${domId}-description`} style={{ color: '#64748b', fontSize: '0.85rem', marginBottom: '0.4rem' }}>{effectiveField.description}</div>}
        {body}
      </div>
    );
  };

  const renderNode = (node: FormElementLayout, key: string, groupContext?: GroupContext): ReactNode => {
    const id = idOf(node);
    if ((node.type === 'button' || node.uiElement === 'Button') && id) {
      const dynamic = uiStates[`buttons:${id}`];
      if (dynamic?.visible === false) return null;
      return <button key={key} type="button" className="btn" disabled={readOnly || busy || groupContext?.disabled || dynamic?.enabled === false || dynamic?.loading === true} onClick={() => scriptClientRef.current?.clickButton(id)}>{dynamic?.loading ? t('Wird ausgeführt…') : dynamic?.label || node.label || node.content || id}</button>;
    }
    if (node.type === 'header') return <h2 key={key}>{node.content}</h2>;
    if (node.type === 'paragraph' || node.type === 'text') return <p key={key} style={{ color: '#475569' }}>{node.content}</p>;
    if (node.type === 'line-break') return <hr key={key} />;
    if (node.type === 'row') {
      const columns = node.children || [];
      const fallback = Math.max(1, Math.floor(12 / (columns.length || 1)));
      const span = (value: number | undefined, defaultSpan: number) =>
        value && Number.isInteger(value) && value >= 1 && value <= 12 ? value : defaultSpan;
      const gap = (node as FormElementLayout & { gap?: string }).gap;
      return <div key={key} className="form-row-container">
        <div className="form-row-grid" style={{ gap: gap || '1rem' }}>
          {columns.map((column, index) => {
            const large = span(column.spanLarge, fallback);
            const style = {
              '--span-large': large, '--span-medium': span(column.spanMedium, large),
              '--span-small': span(column.spanSmall, 12),
            } as CSSProperties;
            return <div key={index} className="form-row-slot" style={style}>
              {column.type === 'column'
                ? column.children?.map((child, i) => renderNode(child, `${key}-${index}-${i}`, groupContext))
                : renderNode(column, `${key}-${index}`, groupContext)}
            </div>;
          })}
        </div>
      </div>;
    }
    if (node.type === 'column') return <div key={key} style={{ minWidth: 0 }}>{node.children?.map((child, index) => renderNode(child, `${key}-${index}`, groupContext))}</div>;
    if (node.type === 'container' || node.type === 'form' || node.type === 'section' || node.type === 'tab') {
      const componentKind = node.type === 'container' ? 'groups' : node.type === 'section' ? 'sections' : node.type === 'tab' ? 'tabs' : 'forms';
      const componentId = id || '';
      const dynamic = uiStates[`${componentKind}:${componentId}`];
      if (dynamic?.visible === false) return null;
      // Only a container/section/tab that actually has a label is worth its
      // own bordered box + heading - an unlabeled wrapper (e.g. the single
      // top-level container every Form Section's layout starts with) would
      // otherwise draw an empty, heading-less box around everything else,
      // one more nested "box in a box" with nothing to show for it.
      const decorated = node.type !== 'form' && Boolean(node.label);

      const groupSection = (body: ReactNode, disabled = readOnly) => {
        const options = node as FormElementLayout & { collapsible?: boolean; initiallyCollapsed?: boolean };
        const title = node.label || (node.repeatable ? id : undefined);
        const actions = node.type === 'container' && <ExtensionSlot name="form:group:actions" context={{ groupId: componentId, label: node.label, readOnly: disabled }} />;
        const framed = decorated || node.repeatable;
        const style = { border: framed ? '1px solid #e2e8f0' : undefined, borderRadius: framed ? '8px' : undefined, padding: framed ? '1rem' : undefined, marginBottom: '1rem' };
        if (node.type === 'container' && options.collapsible && title) {
          // A disabled detail group must not leave an empty disclosure in the live form.
          const excluded = (item: FormElementLayout): boolean => {
            if (item.children?.length) return item.children.every(excluded);
            const field = fieldById.get(idOf(item) || '');
            return !!field && !field.required && hiddenFieldIds.includes(field.id)
              && ![...requiredNow].some((path) => path.startsWith(pathIn(groupContext?.steps ?? [], '')) && fieldIdFromIssuePath(path) === field.id);
          };
          if (!node.repeatable && hiddenFieldIds.length && excluded(node)) return null;
          const invalid = new Set((submitted || alwaysShowValidation) ? validation.issues.filter(isBlockingIssue).map(issue => fieldIdFromIssuePath(issue.path)) : []);
          const hasError = (item: FormElementLayout): boolean =>
            invalid.has(idOf(item) || '') || Boolean(item.children?.some(hasError));
          return <details key={key} style={style} open={!options.initiallyCollapsed || (invalid.size > 0 && hasError(node))}>
            <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{title}</summary>
            <div style={{ marginTop: '.75rem' }}>{actions}{body}</div>
          </details>;
        }
        return <section key={key} style={style}>
          {framed && title && <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
            <h3 style={{ margin: 0 }}>{title}</h3>{actions}
          </div>}
          {body}
        </section>;
      };

      if (node.type === 'container' && node.repeatable === true && id) {
        const descriptor = groupById.get(id);
        // An inner group has its rows in the outer row it is drawn in.
        const outer = groupContext?.steps ?? [];
        const groupPath = pathIn(outer, id);
        const rows = rowsOf((groupContext ? groupContext.row : values)[id]);
        const keysId = keyIn(id, groupContext);
        const rowKeys = rowKeysFor(keysId, rows.length);
        const maximumReached = descriptor?.repeatMax !== -1
          && descriptor?.repeatMax !== undefined
          && rows.length >= descriptor.repeatMax;
        const groupDisabled = readOnly || groupContext?.disabled === true || dynamic?.enabled === false || dynamic?.readonly === true;
        const contextOf = (row: GroupRow, index: number): GroupContext => (
          { groupId: id, index, row, disabled: groupDisabled, steps: [...outer, { groupId: id, index }], rowKey: rowKeys[index] });
        // A new row is what the form itself starts with: defaults, and the
        // entries its inner groups have to have.
        const addRow = () => {
          markChanged(keysId);
          const start = CoreRuntime.createInitialRuntimeValues({ layout: { type: 'form', children: [{ ...node, repeatMin: 1 }] }, locales: definition.locales });
          const [row] = rowsOf(start[id]);
          replaceGroupRows(outer, id, [...rows, row], { type: 'add', index: rows.length, item: row });
        };
        // Duplicate: a deep copy, inner rows included, so editing the copy
        // never mutates the source row through a shared reference.
        const duplicateRow = (index: number) => {
          markChanged(keysId);
          const copy = structuredClone(rows[index]);
          const nextRows = rows.slice();
          nextRows.splice(index + 1, 0, copy);
          insertRowKeyAfter(keysId, index);
          replaceGroupRows(outer, id, nextRows, { type: 'add', index: index + 1, item: copy });
        };
        // Reorder: swaps two adjacent rows in place - no add/remove Form
        // Script event fires (nothing was added or removed, see
        // replaceGroupRows' own `!action` branch), just a plain values sync.
        const moveRow = (index: number, direction: -1 | 1) => {
          const target = index + direction;
          if (target < 0 || target >= rows.length) return;
          markChanged(keysId);
          const nextRows = rows.slice();
          [nextRows[index], nextRows[target]] = [nextRows[target], nextRows[index]];
          swapRowKeys(keysId, index, target);
          replaceGroupRows(outer, id, nextRows);
        };
        const rowActions = (index: number, row: GroupRow) => (
          <div style={{ display: 'flex', gap: '0.25rem', alignItems: 'center' }}>
            <button
              type="button"
              title={t('Nach oben verschieben')}
              aria-label={t('Nach oben verschieben')}
              disabled={groupDisabled || index === 0}
              onClick={() => moveRow(index, -1)}
              style={{ border: 0, background: 'transparent', color: '#475569', cursor: 'pointer', padding: '0.15rem 0.4rem' }}
            >
              ↑
            </button>
            <button
              type="button"
              title={t('Nach unten verschieben')}
              aria-label={t('Nach unten verschieben')}
              disabled={groupDisabled || index === rows.length - 1}
              onClick={() => moveRow(index, 1)}
              style={{ border: 0, background: 'transparent', color: '#475569', cursor: 'pointer', padding: '0.15rem 0.4rem' }}
            >
              ↓
            </button>
            <button
              type="button"
              disabled={groupDisabled || maximumReached}
              onClick={() => duplicateRow(index)}
              style={{ border: 0, background: 'transparent', color: '#475569', cursor: 'pointer' }}
            >
              {t('Duplizieren')}
            </button>
            <button
              type="button"
              disabled={groupDisabled || rows.length <= (descriptor?.repeatMin || 0)}
              onClick={() => {
                markChanged(keysId);
                removeRowKey(keysId, index);
                replaceGroupRows(
                  outer,
                  id,
                  rows.filter((_item, itemIndex) => itemIndex !== index),
                  { type: 'remove', index, item: row },
                );
              }}
              style={{ border: 0, background: 'transparent', color: '#b91c1c', cursor: 'pointer' }}
            >
              {t('Entfernen')}
            </button>
          </div>
        );
        const addRowButton = <button type="button" disabled={groupDisabled || maximumReached} onClick={addRow} style={{ border: '1px dashed #94a3b8', background: 'transparent', borderRadius: '6px', padding: '0.45rem 0.75rem', color: '#475569', cursor: 'pointer' }}>{t('+ Eintrag hinzufügen')}</button>;
        const groupIssuesFooter = validation.issues.filter((issue) => issue.path === groupPath && (alwaysShowValidation || (isBlockingIssue(issue) ? submitted : touchedFields[keysId] !== undefined))).map((issue, index) => {
          const warning = !isBlockingIssue(issue);
          return (
            <div
              key={`${id}-group-issue-${index}`}
              style={{
                display: 'flex', alignItems: 'flex-start', gap: '0.35rem', marginTop: '0.35rem',
                fontSize: '0.8rem', color: warning ? '#b45309' : '#b91c1c', background: warning ? '#fef3c7' : '#fee2e2',
                border: `1px solid ${warning ? '#fde68a' : '#fecaca'}`, borderRadius: '5px', padding: '0.3rem 0.55rem',
              }}
            >
              <span aria-hidden="true">{warning ? '⚠' : '⨯'}</span>
              <span>{issue.message}</span>
            </div>
          );
        });

        // Table mode (P0.2 audit, 2026-09-05): one column per LEAF field,
        // flattening through any row/column/plain-container wrappers (see
        // collectTableColumns) - a repeatable CLUSTER of short, simple
        // fields (a medication list, a lab-result panel) is often more
        // naturally scanned as a table than scrolled through as N separate
        // cards. Falls back to the existing card layout below whenever
        // displayMode isn't explicitly 'table' - fully opt-in, no visual
        // change for any existing form.
        if (node.displayMode === 'table') {
          const columns = collectTableColumns(node);
          const innerGroups = collectInnerGroups(node);
          return groupSection(<>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      {columns.map((column, columnIndex) => {
                        const columnField = fieldById.get(idOf(column) || '');
                        return (
                          <th key={idOf(column) || columnIndex} style={{ textAlign: 'left', padding: '0.4rem 0.5rem', borderBottom: '2px solid #e2e8f0', fontSize: '0.85rem', color: '#475569' }}>
                            {columnField?.label || column.label || idOf(column)}
                            {columnField && (columnField.required || rows.some((_row, index) => requiredNow.has(`${groupPath}[${index}].${columnField.id}`))) && <span style={{ color: '#dc2626' }}> *</span>}
                          </th>
                        );
                      })}
                      <th style={{ borderBottom: '2px solid #e2e8f0' }} />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => {
                      const background = index % 2 === 1 ? '#f8fafc' : undefined;
                      const line = innerGroups.length ? undefined : '1px solid #e2e8f0';
                      return <Fragment key={rowKeys[index]}>
                        <tr style={{ background }}>
                          {columns.map((column, columnIndex) => (
                            <td key={idOf(column) || columnIndex} style={{ padding: '0.4rem 0.5rem', borderBottom: line, verticalAlign: 'top' }}>
                              {renderField(column, contextOf(row, index), true)}
                            </td>
                          ))}
                          <td style={{ padding: '0.4rem 0.5rem', borderBottom: line, whiteSpace: 'nowrap' }}>{rowActions(index, row)}</td>
                        </tr>
                        {innerGroups.length > 0 && (
                          <tr style={{ background }}>
                            <td colSpan={columns.length + 1} style={{ padding: '0 0.5rem 0.4rem 1.5rem', borderBottom: '1px solid #e2e8f0' }}>
                              {innerGroups.map((inner, innerIndex) => renderNode(inner, `${key}-inner-${innerIndex}`, contextOf(row, index)))}
                            </td>
                          </tr>
                        )}
                      </Fragment>;
                    })}
                  </tbody>
                </table>
              </div>
              <div style={{ marginTop: '0.75rem' }}>{addRowButton}</div>
              {groupIssuesFooter}
            </>, groupDisabled);
        }

        return groupSection(<>
            {rows.map((row, index) => (
              <div key={rowKeys[index]} style={{ border: '1px solid #e2e8f0', borderRadius: '8px', padding: '1rem', marginBottom: '0.75rem', background: '#f8fafc' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                  <strong>{node.label || id} {index + 1}</strong>
                  {rowActions(index, row)}
                </div>
                {node.children?.map((child, childIndex) => renderNode(child, `${key}-${childIndex}`, contextOf(row, index)))}
              </div>
            ))}
            {addRowButton}
            {groupIssuesFooter}
          </>, groupDisabled);
      }

      return groupSection(node.children?.map((child, index) => renderNode(child, `${key}-${index}`, groupContext)));
    }
    return renderField(node, groupContext);
  };

  // Every host uses the same script and dynamic field rules, including
  // external submissions and sections outside the selected tab.
  async function check(finalize: boolean) {
    setSubmitted(true);
    try {
      await checkAll(finalize);
    } catch (error) {
      // After the errors are on the page.
      setTimeout(() => focusFirstInvalid(formElement.current));
      throw error;
    }
  }

  async function checkAll(finalize: boolean) {
    const client = scriptClientRef.current;
    if (formScript?.compiled.trim() && !client) throw new Error(t('Form Script ist noch nicht bereit.'));
    if (client) {
      const errors = await client.validate(valuesRef.current);
      setScriptErrors(errors);
      const blocker = Object.values(errors).find(entry => entry.severity === 'error');
      if (blocker) throw new Error(blocker.message || t('Die Script-Validierung enthält Fehler.'));
      const event = await client.runLifecycle('onValidation', valuesRef.current);
      if (event.cancelled) throw new Error(event.message || t('Die Script-Validierung ist fehlgeschlagen.'));
    }
    // Script errors above are fresh. React state may still contain the last attempt.
    const issue = validation.issues.find(item => item.code !== 'script' && isBlockingIssue(item));
    if (issue) throw new Error(issue.message);
    if (client && finalize) {
      const before = await client.runLifecycle('beforeSubmit', valuesRef.current);
      if (before.cancelled) throw new Error(before.message || t('Das Absenden wurde vom Form Script abgebrochen.'));
    }
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || readOnly) return;
    const client = scriptClientRef.current;
    try {
      await check(true);
      if (await onSubmit?.(persistentValues()) === false) return;
      await client?.runLifecycle('afterSubmit', valuesRef.current);
    } catch (error) {
      setToast({
        level: 'error',
        message: error instanceof Error ? error.message : t('Das Formular konnte nicht abgesendet werden.'),
      });
    }
  };

  const formContent = (
    // autoComplete="off" (plus autoComplete="off" repeated on the individual
    // free-text/textarea inputs below - browsers, Chrome especially, don't
    // reliably honor the form-level opt-out alone for fields with no
    // semantic autocomplete token) - confirmed live (2026-09-02): Chrome's
    // own autofill silently pre-filled clinical fields (diagnosis text,
    // medication name, dosing) with values typed into a same-shaped field
    // earlier in the browser session, for a DIFFERENT patient. In a
    // clinical documentation tool that's a real risk of a clinician
    // unknowingly submitting stale/wrong data - never something to leave to
    // browser heuristics.
    <form ref={formElement} id={formElementId} autoComplete="off" noValidate onSubmit={(event) => void submit(event)} style={{ maxWidth: chromeless ? '100%' : '960px', margin: chromeless ? 0 : '0 auto' }}>
      <div style={chromeless ? { padding: 0 } : { background: 'white', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '1.5rem' }}>
        {toast && <div role={toast.level === 'error' ? 'alert' : 'status'} style={{ marginBottom: '1rem', padding: '0.75rem 1rem', borderRadius: '8px', background: toast.level === 'error' ? '#fef2f2' : toast.level === 'success' ? '#f0fdf4' : '#eff6ff', color: toast.level === 'error' ? '#b91c1c' : toast.level === 'success' ? '#15803d' : '#1d4ed8', display: 'flex', justifyContent: 'space-between', gap: '1rem' }}><span>{toast.message}</span><button type="button" aria-label={t('Meldung schließen')} onClick={() => setToast(null)} style={{ border: 0, background: 'transparent', cursor: 'pointer' }}>×</button></div>}
        {showHeader && definition.name && <header style={{ marginBottom: '1.5rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}><div><h1 style={{ margin: 0 }}>{definition.name}</h1><div style={{ color: '#64748b', fontSize: '0.85rem' }}>Version {definition.version}</div></div><ExtensionSlot name="form:header:actions" context={{ readOnly }} /></header>}
        {renderNode(definition.layout, 'root')}
        {showSubmit && !readOnly && <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: '1rem', display: 'flex', justifyContent: 'flex-end' }}><button type="submit" className="btn" disabled={busy || (submitted && !validation.valid)}>{submitLabel}</button></div>}
        {submitted && !validation.valid && <div role="alert" style={{ color: '#b91c1c', marginTop: '0.75rem' }}>{openIssuesText(validation.issues.filter(isBlockingIssue).length)}</div>}
      </div>
      <ExtensionSlot name="form:overlay" context={{ readOnly }} />
    </form>
  );

  return (
    <ExtensionWrapperSlot name="form:wrapper" context={{ values, setValues, definition, patientId, ehrId, encounterId }}>
      {formContent}
      <PrefillConflictDialog conflicts={pendingPrefillConflicts} onResolve={resolvePrefillConflicts} />
    </ExtensionWrapperSlot>
  );
});

export default FormRuntime;

import { t } from 'core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  changedTestValues, otherTypesOf, readMappingTest,
  type MappingField, type MappingTemplateDetail, type MappingTest, type MappingTestValue, type MappingTestValues, type TestReading, type TestState,
} from 'core';
import { messageOf, RequestError, testValues } from './mappingApi';
import { refusalText } from './testValue';

/** What the last test showed, compared with the one before. */
export interface TestNews {
  /** Fields with a new value. */
  fields: string[];
  /** Fields that nobody touched and that arrive since then, or no longer. */
  others: Array<{ flatPath: string; arrives: boolean }>;
  at: string;
  milliseconds: number;
  left: boolean;
}
export interface TestProblem {
  message: string;
  /** Fields whose value is to blame, or may be. */
  fields: string[];
}

interface State extends TestReading {
  /** Which template and run the test started from. */
  key: string;
  values: MappingTestValues;
  /** The last document that arrived in FHIR. */
  tested?: TestState;
  document?: Record<string, unknown>;
  changed: ReadonlySet<string>;
  edited: ReadonlySet<string>;
  news?: TestNews;
  problem?: TestProblem;
  busy: boolean;
}

const NONE: ReadonlySet<string> = new Set();

function begin(key: string, detail: MappingTemplateDetail | null): State {
  const values = detail?.test?.values ?? {};
  const results = detail?.run?.results ?? [];
  const resource = detail?.run?.sample?.resource;
  return { key, values, results, known: results, changed: NONE, edited: NONE, busy: false, ...(resource ? { tested: { values, resource } } : {}) };
}

const arrivals = (results: TestReading['results']): Map<string, boolean> => new Map(results.map(({ flatPath, outcome }) => [flatPath, outcome === 'arrives' || outcome === 'unclear']));

/** Takes in what a test showed. `typing`: someone already changed the next value, so what is on the screen stays. */
function settle(state: State, start: MappingTestValues, fields: readonly MappingField[], test: MappingTest, typing: boolean): State {
  const values = typing ? state.values : test.values;
  const edited = changedTestValues(state.tested?.values ?? start, test.values);
  if (!test.resource) {
    return { ...state, values, news: undefined, problem: { message: t('Mit diesen Werten kommt das ganze Dokument nicht in FHIR an, auch die anderen Felder nicht.'), fields: edited } };
  }
  const now = { values: test.values, resource: test.resource };
  const { results, known, changed } = readMappingTest({ fields, last: state, now, ...(state.tested ? { before: state.tested } : {}) });
  const before = arrivals(state.results);
  const others = [...arrivals(results)].flatMap(([flatPath, arrives]) =>
    (before.has(flatPath) && before.get(flatPath) !== arrives && !edited.includes(flatPath) ? [{ flatPath, arrives }] : []));
  return {
    ...state, values, results, known, tested: now, document: test.document, changed: new Set(changed), problem: undefined,
    news: { fields: edited, others, at: test.at, milliseconds: test.milliseconds, left: test.left },
  };
}

/** How long to wait for the next key before a value is tested. */
export const TYPING_PAUSE = 900;

interface Session { values: MappingTestValues; untested: boolean; sending: boolean; again: boolean; timer?: number; over: boolean }
const session = (values: MappingTestValues): Session => ({ values, untested: false, sending: false, again: false, over: false });

export interface ValueTest {
  values: MappingTestValues;
  units: Record<string, string[]>;
  /** The resource that belongs to the values, once one is known. */
  resource?: unknown;
  changed: ReadonlySet<string>;
  edited: ReadonlySet<string>;
  news?: TestNews;
  problem?: TestProblem;
  busy: boolean;
  /** Nothing can be changed while a run is on. */
  locked: boolean;
  /** An empty value leaves the field out. `at once` for what is chosen rather than typed. */
  change: (flatPath: string, value: MappingTestValue, atOnce?: boolean) => void;
  /** Tests what was typed without waiting any longer. */
  send: () => void;
  /** Back to the values of the last run. Missing while nothing was changed. */
  reset?: () => void;
}

/**
 * Lets people change the value of a field and see at once what becomes of it.
 * Every test saves a document in the connected system, so there is only one at
 * a time, and never one for each key or for merely opening the page.
 */
export function useMappingTest(detail: MappingTemplateDetail | null, locked: boolean): { shown: MappingTemplateDetail | null; test?: ValueTest } {
  const key = detail?.test ? `${detail.templateId} ${detail.run?.id ?? ''}` : '';
  const [state, setState] = useState<State>(() => begin(key, detail));
  const current = state.key === key ? state : begin(key, detail);
  if (current !== state) setState(current);

  const latest = useRef(detail);
  useEffect(() => { latest.current = detail; }, [detail]);
  const live = useRef<Session>(session({}));
  const restart = useCallback(() => {
    window.clearTimeout(live.current.timer);
    live.current.over = true;
    live.current = session(latest.current?.test?.values ?? {});
  }, []);
  useEffect(() => { restart(); return restart; }, [key, restart]);

  const send = useCallback(async (): Promise<void> => {
    const own = live.current;
    const from = latest.current;
    window.clearTimeout(own.timer);
    own.timer = undefined;
    if (!own.untested || !from?.test) return;
    if (own.sending) { own.again = true; return; }
    own.sending = true;
    setState((before) => ({ ...before, busy: true, problem: undefined }));
    do {
      own.again = false;
      own.untested = false;
      const sent = own.values;
      try {
        const test = await testValues(from.templateId, sent);
        if (own.over) return;
        // Read now: by the time the state is set, the next round may have begun.
        const typing = own.untested;
        if (!typing) own.values = test.values;
        setState((before) => settle(before, from.test!.values, from.fields, test, typing));
      } catch (reason) {
        if (own.over) return;
        const refused = reason instanceof RequestError && reason.code === 'refused';
        const problem = (before: State): TestProblem => ({
          message: refused ? refusalText(messageOf(reason)) : messageOf(reason),
          fields: reason instanceof RequestError && reason.fields.length ? reason.fields : refused ? changedTestValues(before.tested?.values ?? from.test!.values, sent) : [],
        });
        setState((before) => ({ ...before, news: undefined, problem: problem(before) }));
      }
    } while (own.again && own.untested);
    own.sending = false;
    setState((before) => ({ ...before, busy: false }));
  }, []);

  const change = useCallback((flatPath: string, value: MappingTestValue, atOnce = false): void => {
    const own = live.current;
    const next = { ...own.values, [flatPath]: value };
    // A document holds only one data type of an entry, so the others make room.
    if (value.value) for (const other of otherTypesOf(flatPath, Object.keys(next))) delete next[other];
    own.values = next;
    own.untested = true;
    window.clearTimeout(own.timer);
    own.timer = window.setTimeout(() => void send(), atOnce ? 0 : TYPING_PAUSE);
    setState((before) => ({ ...before, values: next, edited: new Set([...before.edited, flatPath]) }));
  }, [send]);

  const reset = useCallback(() => { restart(); setState(begin(key, latest.current)); }, [key, restart]);

  const { results, tested, document } = current;
  const shown = useMemo((): MappingTemplateDetail | null => {
    if (!detail || !document || !tested) return detail;
    const { run } = detail;
    return {
      ...detail,
      run: {
        ...(run ?? { id: '', templateId: detail.templateId, resourceType: detail.resourceType ?? '', status: 'finished', step: 'done', progress: {}, remaining: 0, startedAt: '', unexplained: [], outdated: false }),
        results, sample: { document, resource: tested.resource },
      },
      ...(run ? { previous: { id: run.id, startedAt: run.startedAt, results: run.results } } : {}),
    };
  }, [detail, results, tested, document]);

  if (!detail?.test) return { shown };
  return {
    shown,
    test: {
      values: current.values, units: detail.test.units, resource: tested?.resource, changed: current.changed, edited: current.edited, news: current.news, problem: current.problem,
      busy: current.busy, locked, change, send: () => void send(), ...(current.edited.size ? { reset } : {}),
    },
  };
}

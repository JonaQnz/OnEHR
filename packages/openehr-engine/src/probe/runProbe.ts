import { mergeMappingResults, type MappingFieldResult } from 'core';
import { buildProbe, type ProbePlan, type ProbeRequest } from './buildProbe';
import { matchProbe } from './matchProbe';

/** What a run needs from the outside. Whatever these throw ends the run, except a ProbeRefusal. */
export interface ProbeSystem {
  /** Saves a document and returns the id its converted resource will have. */
  save(document: Record<string, unknown>): Promise<string>;
  /** Those of the resources that exist by now. */
  find(ids: readonly string[]): Promise<ReadonlyMap<string, unknown>>;
  wait(milliseconds: number): Promise<void>;
}

/** Thrown by `save` when the document as such is not accepted, e.g. because a value is out of range. */
export class ProbeRefusal extends Error {}

export interface ProbeProgress {
  part: 'first' | 'all' | 'narrow' | 'alone' | 'alternatives';
  /** Documents of this part; it grows with every part. */
  planned: number;
  saved: number;
  arrived: number;
}

export interface ProbeOutcome {
  /** One entry per field, plus the moment and author of the document. */
  results: MappingFieldResult[];
  /** Places in FHIR that changed without a field explaining it. */
  unexplained: string[];
  /** A document together with what became of it. */
  sample?: { document: Record<string, unknown>; resource: unknown };
  /** What was said about the first document that was not accepted. */
  refusal?: string;
}

/** Most runs need fewer. Finding out which fields cost the document takes more. */
export const MOST_DOCUMENTS = 20;
export const MOST_DOCUMENTS_WHEN_BLOCKED = 40;
const FIRST_PART = 12;
const LATER_PART = 4;
/** Kept free while looking for the fields that stand in the way. */
const RESERVE = 8;
const PATIENCE = 30_000;
const AT_ONCE = 4;
/** No other part uses this round. */
const NARROWING = 9;

type Failure = 'refused' | 'silent';
type Sent = { state: 'arrived'; resource: unknown } | { state: Failure };
/** Fields of which at least one keeps the document from arriving. */
interface Suspects { fields: string[]; state: Failure }

/**
 * Finds out where the fields of a template arrive, with as few documents as possible:
 * 1. Everything filled in. If such a document never arrives, the fields that keep it
 *    from arriving are found by halving, and the others are tested without them.
 * 2. The lost fields once more on their own: some only arrive while others are empty.
 * 3. The other data types of entries that allow several.
 */
export async function runProbe(
  request: Omit<ProbeRequest, 'round' | 'maxDocuments' | 'only'>,
  system: ProbeSystem,
  report: (progress: ProbeProgress) => void = () => undefined,
): Promise<ProbeOutcome> {
  const all = [...new Set(request.fields)];
  let most = MOST_DOCUMENTS;
  const progress: ProbeProgress = { part: 'first', planned: 1, saved: 0, arrived: 0 };
  const outcome: ProbeOutcome = { results: [], unexplained: [] };
  let patience = PATIENCE;
  let round = 0;
  const room = (): number => most - progress.saved;
  const add = (results: MappingFieldResult[], alone = false): void => { outcome.results = mergeMappingResults(outcome.results, results, alone); };

  const send = async (documents: ProbePlan['documents']): Promise<Sent[]> => {
    const ids: (string | undefined)[] = [];
    for (let start = 0; start < documents.length; start += AT_ONCE) {
      ids.push(...await Promise.all(documents.slice(start, start + AT_ONCE).map(async (document) => {
        try {
          const id = await system.save(document);
          progress.saved += 1;
          report({ ...progress });
          return id;
        } catch (error) {
          if (!(error instanceof ProbeRefusal)) throw error;
          outcome.refusal ??= error.message;
          return undefined;
        }
      })));
    }
    const found = new Map<string, unknown>();
    for (let waited = 0, pause = 400; ; pause = Math.min(pause * 1.5, 3000)) {
      const open = ids.filter((id): id is string => id !== undefined && !found.has(id));
      if (!open.length) break;
      for (const [id, resource] of await system.find(open)) found.set(id, resource);
      const arrived = open.filter((id) => found.has(id)).length;
      if (arrived) {
        progress.arrived += arrived;
        report({ ...progress });
        // Once it is known how long a conversion takes, a missing document is noticed sooner.
        patience = Math.min(PATIENCE, Math.max(8000, waited * 5));
      }
      if (arrived === open.length || waited >= patience) break;
      await system.wait(pause);
      waited += pause;
    }
    return ids.map((id): Sent => (id === undefined ? { state: 'refused' } : found.has(id) ? { state: 'arrived', resource: found.get(id) } : { state: 'silent' }));
  };

  /** Fills in these fields and compares. Stops where already the first document fails: the others would fail, too. */
  const test = async (part: ProbeProgress['part'], limit: number, only?: ReadonlySet<string>, prefer = request.prefer): Promise<Sent['state']> => {
    round = Math.min(round + 1, NARROWING - 1);
    const plan = buildProbe({ ...request, ...(only ? { only } : {}), ...(prefer ? { prefer } : {}), maxDocuments: Math.min(limit, room()), round });
    Object.assign(progress, { part, planned: progress.saved + plan.documents.length });
    report({ ...progress });
    const sent = await send(plan.documents.slice(0, 1));
    const [first] = sent;
    if (first?.state !== 'arrived') return first?.state ?? 'silent';
    if (part === 'first') progress.part = 'all';
    outcome.sample ??= { document: plan.documents[0] ?? {}, resource: first.resource };
    sent.push(...await send(plan.documents.slice(1)));
    const { results, unexplained } = matchProbe(plan, sent.map((entry) => (entry.state === 'arrived' ? entry.resource : undefined)));
    add(results, part === 'alone');
    outcome.unexplained = [...new Set([...outcome.unexplained, ...unexplained])];
    return 'arrived';
  };

  const untested = (paths: string[], reason: 'refused' | 'not-converted' | 'no-room'): void => add(paths.map((flatPath) => ({ flatPath, outcome: 'untested', targets: [], reason })));

  /** Halves the fields until those are found that cost the document. Returns the ones that can be filled in together. */
  const narrow = async (fields: string[], state: Failure, prefer = request.prefer): Promise<Set<string>> => {
    const attempt = async (groups: string[][]): Promise<Sent['state'][]> => {
      if (!groups.length) return [];
      Object.assign(progress, { part: 'narrow', planned: progress.saved + groups.length });
      report({ ...progress });
      const sent = await send(groups.map((only) => buildProbe({ ...request, only: new Set(only), ...(prefer ? { prefer } : {}), maxDocuments: 1, round: NARROWING }).documents[0] ?? {}));
      return sent.map((entry) => entry.state);
    };
    const giveUp = (group: Suspects): void => untested(group.fields, group.state === 'refused' ? 'refused' : 'not-converted');

    // If not even the demanded fields arrive, there is nothing to narrow down.
    const [least = 'silent'] = await attempt([[]]);
    if (least !== 'arrived') { giveUp({ fields, state: least }); return new Set(); }

    most = MOST_DOCUMENTS_WHEN_BLOCKED;
    const usable: string[] = [];
    let suspects: Suspects[] = [{ fields, state }];
    while (suspects.length) {
      if (suspects.length > room() - RESERVE) { suspects.forEach(giveUp); break; }
      const next: Suspects[] = [];
      const halves = suspects.map((group) => {
        const middle = Math.ceil(group.fields.length / 2);
        return { front: group.fields.slice(0, middle), back: group.fields.slice(middle), state: group.state };
      });
      const fronts = await attempt(halves.map(({ front }) => front));
      const open: string[][] = [];
      halves.forEach(({ front, back, state: before }, index) => {
        const result = fronts[index] ?? 'silent';
        const [only] = front;
        if (result === 'arrived') {
          usable.push(...front);
          // Then it must be the other half. A single field is not blamed before it has been tried on its own.
          if (back.length) next.push({ fields: back, state: before });
          return;
        }
        if (front.length > 1) next.push({ fields: front, state: result });
        else if (only) add([result === 'refused' ? { flatPath: only, outcome: 'untested', targets: [], reason: 'refused' } : { flatPath: only, outcome: 'lost', targets: [], reason: 'blocks' }]);
        if (back.length) open.push(back);
      });
      if (open.length > room() - RESERVE) open.forEach((group) => giveUp({ fields: group, state: 'silent' }));
      else (await attempt(open)).forEach((result, index) => { const group = open[index] ?? []; if (result === 'arrived') usable.push(...group); else next.push({ fields: group, state: result }); });
      suspects = next;
    }
    return new Set(usable);
  };

  const first = await test('first', FIRST_PART);
  if (first !== 'arrived') {
    const usable = await narrow(all, first);
    if (usable.size && await test('all', FIRST_PART, usable) !== 'arrived') untested([...usable], 'not-converted');
  }

  const known = new Set(all);
  const lost = outcome.results.filter((result) => result.outcome === 'lost' && result.reason !== 'blocks' && known.has(result.flatPath)).map(({ flatPath }) => flatPath);
  if (outcome.sample && lost.length && room() > 0) await test('alone', LATER_PART, new Set(lost));

  const open = (): string[] => {
    const settled = new Set(outcome.results.filter(({ reason }) => reason !== 'no-room').map(({ flatPath }) => flatPath));
    return all.filter((path) => !settled.has(path));
  };
  for (let left = open(); outcome.sample && left.length && room() > 1;) {
    const wanted = new Set(left);
    const state = await test('alternatives', LATER_PART, wanted, wanted);
    if (state !== 'arrived') {
      const usable = await narrow(left, state, wanted);
      if (usable.size && room() > 1) await test('alternatives', LATER_PART, usable, usable);
    }
    const next = open();
    if (next.length >= left.length) break;
    left = next;
  }
  untested(open(), 'no-room');
  return outcome;
}

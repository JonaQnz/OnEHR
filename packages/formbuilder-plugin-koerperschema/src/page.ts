/**
 * The page itself. Runs in the closed frame onEHR draws a plugin's own view in
 * (see html.ts): no network, no storage, only `onehr.run`.
 */
import { t } from 'plugin-api';
import { REGIONS, VIEW, ZOOMS, type Region } from './body';
import { body, colourOf, heat, labels, marks, numbered, type Numbered } from './draw';
import type { Start } from './html';
import { GRADED, GRADES, isFinding, KINDS, kindOf, labelOf, labelsOf, merge, readText, regionOf, SIZES, writeText, type Entry, type Finding, type SizeKey } from './text';

declare const onehr: { run(actionId: string, input?: object): Promise<{ data?: Record<string, unknown>; message?: string }> };

type Box = [number, number, number, number];
type Child = Node | string | false | undefined;
const SVG = 'http://www.w3.org/2000/svg';

/** Texts only ever become text nodes, so nothing from a form can turn into markup. */
function h(tag: string, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (typeof value === 'function') node.addEventListener(name, value as EventListener);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  node.append(...children.filter((child): child is Node | string => Boolean(child)));
  return node;
}
const icon = (path: string, size = 17): SVGElement => {
  const node = document.createElementNS(SVG, 'svg');
  for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.1, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) node.setAttribute(name, String(value));
  node.innerHTML = path;
  return node;
};
const ICONS = {
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>', redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  save: '<path d="M12 4v11m-5-5 5 5 5-5"/><path d="M5 20h14"/>', bin: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>', back: '<path d="m15 18-6-6 6-6"/>', check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  both: '<path d="M8 7h12m0 0-3.5-3.5M20 7l-3.5 3.5M16 17H4m0 0 3.5-3.5M4 17l3.5 3.5"/>', arrow: '<path d="M4 19C5 10 11 6 19 7m0 0-4.5-4M19 7l-4 4.5"/>', plus: '<path d="M12 5v14M5 12h14"/>',
};
const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const lineOf = (finding: Finding) => writeText([finding], true);

export function start({ mode, fields, field }: Start): void {
  const app = document.getElementById('app')!;
  const editable = mode !== 'read';
  let target = fields.find((entry) => entry.id === field);
  let entries: Entry[] = target ? readText(target.text, target.single) : [];
  let active: Finding | undefined;
  let kind = KINDS[0].id;
  /** What a tap does besides marking: add a region to the finding, or say where it spreads to. */
  let picking: 'more' | 'to' | undefined;
  let past: string[] = []; let future: string[] = [];
  let lastChange = { key: '', at: 0 };
  let zoomed: string | undefined;
  let box: Box = [...VIEW];
  let cursor: string | undefined;
  /** Marked last; the arrow keys go on from here when no pointer is around. */
  let last: string | undefined;

  // ---- Text and form ----
  let saved = target?.text ?? '';
  let known = [saved];
  let status: { text: string; tone: 'good' | 'busy' | 'bad' } | undefined;
  let running = false; let again = false; let timer = 0; let fresh = Date.now();
  const text = () => writeText(entries, target?.single ?? false);

  /** Another text now stands in the form; steps back would undo somebody's typing. */
  const adopt = (next: Entry[], from: string) => { entries = next; saved = from; known = [from]; past = []; future = []; active = undefined; picking = undefined; };

  async function sync(): Promise<void> {
    if (mode !== 'edit' || !target) return;
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        const now = text();
        if (now === saved) break;
        const { data } = await onehr.run('koerperschema.write', { fieldId: target.id, text: now, known });
        if (data?.changed) {
          const theirs = String(data.text ?? '');
          const chosen = active && lineOf(active);
          const typed = readText(theirs, target.single);
          adopt(merge(readText(saved, target.single), entries, typed), theirs);
          past = [JSON.stringify(typed)];
          active = entries.filter(isFinding).find((finding) => lineOf(finding) === chosen);
          again = true;
          paint();
        } else { saved = now; known = [...known.slice(-5), now]; }
      } while (again);
      fresh = Date.now();
      status = { text: t('Steht im Formular.'), tone: 'good' };
    } catch (error) { status = { text: error instanceof Error ? error.message : t('Das hat nicht geklappt.'), tone: 'bad' }; }
    running = false;
    paintOut();
  }
  function later(): void {
    if (mode !== 'edit' || !target) return;
    status = { text: t('Wird übernommen …'), tone: 'busy' };
    clearTimeout(timer);
    timer = window.setTimeout(() => void sync(), 300);
  }
  /** Somebody may have typed in the form in the meantime. */
  async function look(): Promise<void> {
    if (mode !== 'edit' || !target || running || Date.now() - fresh < 1500 || text() !== saved) return;
    fresh = Date.now();
    const { id, single } = target;
    const found = await onehr.run('koerperschema.read', { fieldId: id }).then(({ data }) => data?.text, () => undefined);
    if (typeof found !== 'string' || target?.id !== id || running || text() !== saved || writeText(readText(found, single), single) === writeText(readText(saved, single), single)) return;
    adopt(readText(found, single), found);
    status = { text: t('Neu aus dem Formular gelesen.'), tone: 'good' };
    paint();
  }
  async function choose(id: string): Promise<void> {
    const next = fields.find((entry) => entry.id === id);
    if (!next || next === target) return;
    clearTimeout(timer);
    await sync();
    const found = await onehr.run('koerperschema.read', { fieldId: id }).then(({ data }) => (typeof data?.text === 'string' ? data.text : next.text), () => next.text);
    // Until a field was chosen, the drawing belongs to none and moves along.
    const mine = target ? [] : entries;
    target = next;
    adopt([...readText(found, next.single), ...mine], found);
    status = undefined;
    paint();
    if (mine.length) later();
  }

  // ---- Changes ----
  function change(key: string, apply: () => void): void {
    const now = Date.now();
    // Typing a note is one step, not one per letter.
    if (!key || key !== lastChange.key || now - lastChange.at > 1200) { past.push(JSON.stringify(entries)); past = past.slice(-60); }
    lastChange = { key, at: now };
    future = [];
    apply();
    later();
  }
  function step(from: string[], to: string[]): void {
    const snapshot = from.pop();
    if (!snapshot) return;
    const index = active ? entries.indexOf(active) : -1;
    to.push(JSON.stringify(entries));
    entries = JSON.parse(snapshot) as Entry[];
    const same = entries[index];
    active = same !== undefined && isFinding(same) ? same : undefined;
    picking = undefined; lastChange = { key: '', at: 0 };
    later(); paint();
  }
  const undo = () => step(past, future);
  const redo = () => step(future, past);

  function drop(finding: Finding): void { entries = entries.filter((entry) => entry !== finding); if (active === finding) { active = undefined; picking = undefined; } }
  function add(regions: string[]): void {
    active = { kind, regions, words: [], to: [], note: '' };
    entries = [...entries, active];
  }
  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value]);

  function mark(id: string): void {
    last = id;
    if (!editable) { active = entries.filter(isFinding).find((finding) => finding.regions.includes(id)); paint(); return; }
    ripple(id);
    if (active && picking === 'to') {
      const finding = active;
      if (!finding.regions.includes(id)) change('', () => { finding.to = toggle(finding.to, id); });
    } else if (active && (picking === 'more' || active.regions.includes(id))) {
      const finding = active;
      change('', () => {
        finding.regions = toggle(finding.regions, id);
        finding.to = finding.to.filter((entry) => !finding.regions.includes(entry));
        if (!finding.regions.length) drop(finding);
      });
    } else {
      const there = entries.filter(isFinding).find((finding) => finding.kind === kind && finding.regions.includes(id));
      if (there) active = there; else change('', () => add([id]));
    }
    paint();
  }
  function tap(id: string): void {
    const region = regionOf(id)!;
    if (region.zoom && !zoomed) zoom(region.zoom); else mark(id);
  }

  // ---- Drawing ----
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'body'); svg.setAttribute('viewBox', VIEW.join(' ')); svg.setAttribute('tabindex', '0'); svg.setAttribute('role', 'application');
  svg.setAttribute('aria-label', t('Körperzeichnung. Pfeiltasten wählen eine Region{value}. Rechts und links aus Sicht des Patienten.', { value: editable ? t(', Eingabe markiert sie') : '' }));
  svg.innerHTML = `${body()}<g data-layer="marks"></g><g data-layer="cells" clip-path="url(#shape)">${REGIONS.map(({ id, path }) => `<path class="cell" data-id="${id}" d="${path}"/>`).join('')}</g><g data-layer="ripples"></g><g data-layer="labels" pointer-events="none"></g>`;
  const layer = (name: string) => svg.querySelector<SVGGElement>(`[data-layer="${name}"]`)!;
  layer('marks').setAttribute('pointer-events', 'none');
  const tip = h('div', { class: 'tip', hidden: true });
  const spoken = h('div', { class: 'sr', role: 'status' });
  const tools = h('div', { class: 'tools' });
  const panel = h('div', { class: 'panel' });
  const stage = h('div', { class: 'stage' }, svg, tools, tip, spoken);
  const [kinds, card, list, out] = [h('div', { class: 'kinds', role: 'group', 'aria-label': t('Was markieren?') }), h('div'), h('div', { class: 'list' }), h('div')];

  const findings = (): Numbered[] => numbered(entries);
  const scale = () => Math.max(0.2, box[2] / VIEW[2]);
  function paintLabels(): void { layer('labels').innerHTML = labels(findings(), scale(), active); }
  function paintBody(): void {
    layer('marks').innerHTML = marks(findings(), active);
    paintLabels();
    stage.style.setProperty('--tool', picking === 'to' && active ? colourOf(active) : colourOf({ kind }));
  }
  function ripple(id: string): void {
    const at = regionOf(id)?.at;
    if (!at) return;
    const ring = document.createElementNS(SVG, 'circle');
    for (const [name, value] of Object.entries({ class: 'ripple', cx: at[0], cy: at[1], r: 12 * scale() })) ring.setAttribute(name, String(value));
    layer('ripples').append(ring);
    setTimeout(() => ring.remove(), 600);
  }
  let flight = 0;
  function zoom(id: string | undefined): void {
    zoomed = id;
    stage.classList.toggle('is-near', Boolean(id));
    const from = [...box] as Box; const to = (id ? [...ZOOMS.find((entry) => entry.id === id)!.box] : [...VIEW]) as Box;
    const begin = performance.now(); const length = matchMedia('(prefers-reduced-motion:reduce)').matches ? 1 : 460;
    const mine = flight += 1;
    const frame = (now: number) => {
      if (mine !== flight) return;
      const share = Math.min(1, Math.max(0, (now - begin) / length));
      const eased = share < 0.5 ? 4 * share ** 3 : 1 - (-2 * share + 2) ** 3 / 2;
      box = from.map((value, index) => value + (to[index] - value) * eased) as Box;
      svg.setAttribute('viewBox', box.map((value) => value.toFixed(2)).join(' '));
      paintLabels();
      if (share < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    // A hidden tab draws no frames; the drawing must still arrive.
    setTimeout(() => { if (mine === flight) frame(begin + length); }, length + 80);
    hover(undefined); paintTools();
  }

  // ---- Pointer and keys ----
  function hover(id: string | undefined, event?: PointerEvent): void {
    if (cursor !== id) {
      svg.querySelector('.cell.near')?.classList.remove('near');
      cursor = id;
      if (id) svg.querySelector(`.cell[data-id="${id}"]`)?.classList.add('near');
      const region = id ? regionOf(id) : undefined;
      tip.replaceChildren(...(region ? [labelOf(region), ...(region.zoom && !zoomed ? [h('small', {}, t('antippen zum Vergrößern'))] : [])] : []));
    }
    tip.hidden = !id || !event || event.pointerType === 'touch';
    if (id && event) {
      const place = stage.getBoundingClientRect();
      const half = tip.offsetWidth / 2 + 6;
      tip.style.left = `${Math.min(Math.max(event.clientX - place.left, half), place.width - half)}px`;
      tip.style.top = `${Math.max(event.clientY - place.top, 74)}px`;
    }
  }
  const cellAt = (x: number, y: number) => document.elementFromPoint(x, y)?.closest<SVGElement>('.cell')?.dataset.id;
  /** The region under the pointer. Between two of them runs a hair-thin gap; there, and just beside a finger, the next one counts. */
  function under({ clientX: x, clientY: y, pointerType }: PointerEvent): string | undefined {
    for (const reach of pointerType === 'touch' ? [0, 2, 5, 9] : [0, 2]) {
      for (const [dx, dy] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
        const id = cellAt(x + dx * reach, y + dy * reach);
        if (id) return id;
      }
    }
    return undefined;
  }
  let drag: { from: string; seen: Set<string>; moved: boolean } | undefined;
  svg.addEventListener('pointerdown', (event) => {
    const id = under(event);
    if (!id || event.button !== 0) return;
    drag = { from: id, seen: new Set([id]), moved: false };
    svg.classList.remove('keys');
    if (event.pointerType !== 'touch') event.preventDefault();
    svg.focus({ preventScroll: true });
  });
  svg.addEventListener('pointermove', (event) => {
    const id = under(event);
    hover(id, event);
    // A finger scrolls the page; mouse and pen draw across several regions.
    if (!drag || !id || !editable || event.pointerType === 'touch' || picking === 'to' || !(event.buttons & 1) || drag.seen.has(id)) return;
    const { from } = drag;
    if (!drag.moved) {
      drag.moved = true;
      const keep = active && (picking === 'more' || active.regions.includes(from)) ? active : undefined;
      change('', () => { if (!keep) add([from]); else if (!keep.regions.includes(from)) keep.regions = [...keep.regions, from]; });
    }
    drag.seen.add(id);
    const finding = active!;
    if (!finding.regions.includes(id)) { finding.regions = [...finding.regions, id]; finding.to = finding.to.filter((entry) => entry !== id); }
    ripple(id); later(); paintBody();
  });
  addEventListener('pointerup', (event) => {
    const done = drag; drag = undefined;
    if (!done) return;
    if (done.moved) paint(); else if (under(event) === done.from) tap(done.from);
  });
  addEventListener('pointercancel', () => { drag = undefined; });
  svg.addEventListener('pointerleave', () => hover(undefined));

  function walk(dx: number, dy: number): void {
    const inside = ({ at }: Region) => at[0] > box[0] && at[0] < box[0] + box[2] && at[1] > box[1] && at[1] < box[1] + box[3];
    const start = regionOf(cursor ?? last ?? '');
    const here = start && inside(start) ? start : undefined;
    const best = REGIONS.filter((region) => region !== here && inside(region)).map((region) => {
      if (!here) return { region, cost: region.id === 'front.sternum' ? 0 : region.at[1] };
      const [x, y] = [region.at[0] - here.at[0], region.at[1] - here.at[1]];
      const along = x * dx + y * dy;
      return { region, cost: along > 0.5 ? along + 2.4 * Math.abs(x * dy - y * dx) : Infinity };
    }).sort((a, b) => a.cost - b.cost)[0];
    if (!best || best.cost === Infinity) return;
    hover(best.region.id);
    spoken.textContent = labelOf(best.region);
  }
  svg.addEventListener('keyup', () => svg.classList.add('keys'));
  svg.addEventListener('keydown', (event) => {
    const arrow = ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, [number, number]>)[event.key];
    if (arrow) walk(...arrow);
    else if ((event.key === 'Enter' || event.key === ' ') && cursor) { mark(cursor); spoken.textContent = `${labelOf(regionOf(cursor)!)} ${active?.regions.includes(cursor) ? t('markiert') : t('nicht mehr markiert')}`; }
    else if (event.key === 'Escape' && (picking || zoomed)) { if (picking) { picking = undefined; paint(); } else zoom(undefined); }
    else if ((event.key === 'Delete' || event.key === 'Backspace') && active && editable) { const finding = active; change('', () => drop(finding)); paint(); }
    else return;
    event.preventDefault();
  });
  addEventListener('keydown', (event) => {
    if (!editable || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'z' || (event.target as Element).matches?.('input')) return;
    event.preventDefault();
    if (event.shiftKey) redo(); else undo();
  });
  document.documentElement.addEventListener('pointerenter', () => void look());
  addEventListener('focus', () => void look());

  // ---- Tools over the drawing ----
  function search(): HTMLElement {
    let hits: Region[] = []; let chosen = 0;
    const input = h('input', { type: 'text', placeholder: t('Region suchen'), 'aria-label': t('Region suchen'), role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'hits', autocomplete: 'off' }) as HTMLInputElement;
    const results = h('ul', { class: 'hits', id: 'hits', role: 'listbox', hidden: true });
    const take = (region: Region | undefined) => { if (!region) return; input.value = ''; show(); zoom(region.zoom); mark(region.id); };
    const show = () => {
      const wanted = plain(input.value).split(/\s+/).filter(Boolean);
      hits = wanted.length ? REGIONS.filter((region) => { const words = plain(labelOf(region)).split(/[\s()-]+/); return wanted.every((part) => words.some((word) => word.startsWith(part)) || (part.length > 3 && plain(region.name).includes(part))); }).slice(0, 8) : [];
      chosen = Math.min(chosen, Math.max(0, hits.length - 1));
      results.hidden = !wanted.length;
      input.setAttribute('aria-expanded', String(Boolean(hits.length)));
      results.replaceChildren(...(hits.length ? hits.map((region, index) => h('li', { role: 'option', 'aria-selected': String(index === chosen), pointerdown: (event: Event) => { event.preventDefault(); take(region); } }, labelOf(region))) : [h('li', {}, t('Nichts gefunden'))]));
    };
    input.addEventListener('input', () => { chosen = 0; show(); });
    input.addEventListener('blur', () => { results.hidden = true; });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') chosen = Math.min(chosen + 1, hits.length - 1); else if (event.key === 'ArrowUp') chosen = Math.max(chosen - 1, 0);
      else if (event.key === 'Enter') { event.preventDefault(); take(hits[chosen]); return; } else if (event.key === 'Escape') { input.value = ''; } else return;
      event.preventDefault(); show();
    });
    return h('div', { class: 'find' }, input, results);
  }
  const finder = editable ? search() : undefined;
  const tool = (label: string, path: string, press: () => void, disabled = false) => h('button', { type: 'button', class: 'round', title: label, 'aria-label': label, disabled, click: press }, icon(path));
  function paintTools(): void {
    const focus = tools.contains(document.activeElement) && document.activeElement !== finder?.firstChild ? document.activeElement!.getAttribute('aria-label') : null;
    const buttons: Child[] = picking ? [h('div', { class: 'banner' }, picking === 'to' ? t('Wohin strahlt es aus?') : t('Weitere Regionen antippen'), h('button', { type: 'button', click: () => { picking = undefined; paint(); } }, t('Fertig')))] : [
      zoomed ? h('button', { type: 'button', class: 'pill', 'aria-label': t('Zurück zur Übersicht'), click: () => zoom(undefined) }, icon(ICONS.back, 15), ZOOMS.find((entry) => entry.id === zoomed)!.label) : undefined,
      editable && tool(t('Rückgängig'), ICONS.undo, undo, !past.length), editable && tool(t('Wiederholen'), ICONS.redo, redo, !future.length),
      tool(t('Als PDF speichern'), ICONS.save, () => void saveSheet(), !entries.some(isFinding)),
    ];
    // The search field stays in the page, otherwise it would lose what is being typed.
    for (const child of [...tools.children]) if (child !== finder) child.remove();
    tools.prepend(...buttons.filter((child): child is Node => child instanceof Node));
    if (finder && !finder.parentNode) tools.append(finder);
    if (focus) tools.querySelector<HTMLElement>(`[aria-label="${focus}"]`)?.focus();
  }
  async function saveSheet(): Promise<void> {
    try {
      const { message } = await onehr.run(mode === 'try' ? 'koerperschema.try.sheet' : 'koerperschema.sheet', { text: writeText(entries, false) });
      status = { text: message || t('Blatt gespeichert.'), tone: 'good' };
    } catch (error) { status = { text: error instanceof Error ? error.message : t('Das hat nicht geklappt.'), tone: 'bad' }; }
    paintOut();
  }

  // ---- Panel ----
  function face(level: number | undefined): SVGElement {
    const node = icon('', 44);
    const pain = level ?? 4.4;
    const curve = 5 - pain * 1.1;
    const eyes = pain >= 8 ? '<path d="m7 9.4 2.6 1.3L7 12M17 9.4l-2.6 1.3L17 12"/>' : `<circle cx="8.6" cy="10" r=".6" fill="currentColor"/><circle cx="15.4" cy="10" r=".6" fill="currentColor"/>${pain >= 5 ? '<path d="m6.9 8 2.7-1M17.1 8l-2.7-1" stroke-width="1"/>' : ''}`;
    node.setAttribute('stroke-width', '1.5');
    node.style.color = level === undefined ? '#8a96ad' : pain >= 5 ? '#fff' : '#4a3508';
    node.innerHTML = `<circle cx="12" cy="12" r="10.6" stroke="none" fill="${level === undefined ? '#e9edf5' : heat(level)}"/>${eyes}<path d="M7.8 ${16 - curve * 0.28}Q12 ${16 + curve * 0.55} 16.2 ${16 - curve * 0.28}"/>`;
    return node;
  }
  function chip(key: string, label: string, on: boolean, press: () => void, sign?: string): HTMLElement {
    return h('button', { type: 'button', class: sign ? 'chip add' : 'chip', 'data-key': key, 'aria-pressed': String(on), click: press }, sign && icon(sign, 13), label);
  }
  const places = (ids: string[], remove: (id: string[]) => void) => labelsOf(ids).map((label) => {
    const own = ids.filter((id) => label === labelOf(regionOf(id)!) || (label.includes('beidseits') && ids.includes(regionOf(id)!.mirror || '') && labelsOf([id, regionOf(id)!.mirror!])[0] === label));
    return h('span', { class: 'chip place' }, label, h('button', { type: 'button', 'aria-label': t('{label} entfernen', { label }), click: () => remove(own) }, '×'));
  });

  function paintCard(): void {
    const finding = active;
    if (!finding || !editable) { card.replaceChildren(); card.hidden = true; return; }
    const focus = card.contains(document.activeElement) ? document.activeElement!.getAttribute('data-key') : null;
    const { level, spread, size, groups, name } = kindOf(finding.kind)!;
    const number = findings().find((entry) => entry.finding === finding)?.number ?? 0;
    const edit = (key: string, apply: () => void, repaint = true) => change(key, () => { apply(); if (repaint) queueMicrotask(paint); });
    const mirrored = finding.regions.map((id) => regionOf(id)!.mirror).filter((id): id is string => Boolean(id) && !finding.regions.includes(id!));
    const part = (title: string, ...children: Child[]) => h('div', {}, h('p', { class: 'legend' }, title), ...children);
    card.hidden = false;
    const fresh = card.dataset.number !== `${number}${finding.kind}`;
    card.dataset.number = `${number}${finding.kind}`;
    const inner = h('div', { class: 'card', role: 'group', 'aria-label': `${name} ${number}`, style: `--c:${colourOf(finding)}${fresh ? '' : ';animation:none'}` },
      h('header', {}, h('span', { class: 'num' }, String(number)), h('h4', {}, name),
        h('button', { type: 'button', class: 'round', title: t('Löschen'), 'aria-label': t('{name} {number} löschen', { name, number }), click: () => { change('', () => drop(finding)); paint(); } }, icon(ICONS.bin, 16))),
      h('div', { class: 'chips' },
        ...places(finding.regions, (ids) => { change('', () => { finding.regions = finding.regions.filter((id) => !ids.includes(id)); if (!finding.regions.length) drop(finding); }); paint(); }),
        mirrored.length > 0 && chip('mirror', t('andere Seite auch'), false, () => edit('', () => { finding.regions = [...finding.regions, ...mirrored]; finding.to = finding.to.filter((id) => !mirrored.includes(id)); }), ICONS.both),
        chip('more', 'Region', picking === 'more', () => { picking = picking === 'more' ? undefined : 'more'; paint(); }, ICONS.plus)),
      level && part(t('Stärke'), h('div', { class: 'level' }, face(finding.level), h('div', { style: 'flex:1' },
        h('div', { class: 'steps', role: 'group', 'aria-label': t('Stärke von 0 bis 10') }, ...Array.from({ length: 11 }, (_, value) => h('button', {
          type: 'button', class: `step${finding.level !== undefined && value <= finding.level ? ' lit' : ''}${value < 5 ? ' warm' : ''}`, style: `--s:${heat(value)}`, 'data-key': `level${value}`, 'aria-pressed': String(finding.level === value),
          click: () => edit('', () => { finding.level = finding.level === value ? undefined : value; }),
        }, String(value)))),
        h('div', { class: 'ends' }, h('span', {}, t('kein Schmerz')), h('span', {}, t('stärkster vorstellbarer')))))),
      ...groups.map((group, index) => part(group.title, h('div', { class: 'chips' }, ...group.words.map((word) => chip(`word${index}${word}`, word, finding.words.includes(word), () => edit('', () => {
        const others = group.one ? finding.words.filter((entry) => entry === word || !group.words.includes(entry)) : finding.words;
        finding.words = toggle(others, word);
        if (!finding.words.includes(GRADED)) finding.grade = undefined;
      })))))),
      finding.words.includes(GRADED) && part(t('Dekubitus nach EPUAP'), h('div', { class: 'chips' }, ...GRADES.map((grade) => chip(grade, grade, finding.grade === grade, () => edit('', () => { finding.grade = finding.grade === grade ? undefined : grade; }))))),
      size && part(t('Größe in cm'), h('div', { class: 'sizes' }, ...SIZES.map(([key, label]) => h('label', {}, label, h('input', {
        class: 'field', inputmode: 'decimal', 'data-key': `size${key}`, value: finding.size?.[key] === undefined ? '' : String(finding.size[key]).replace('.', ','),
        input: (event: Event) => {
          const field = event.target as HTMLInputElement;
          const raw = field.value.trim();
          const value = /^\d{1,3}(?:[.,]\d)?$/.test(raw) ? Number(raw.replace(',', '.')) : undefined;
          field.setAttribute('aria-invalid', String(Boolean(raw) && !value));
          field.style.borderColor = raw && !value ? '#dc2626' : '';
          change(`size${key}`, () => { finding.size = { ...finding.size, [key as SizeKey]: value || undefined }; });
          paintList(); paintOut(); paintTools();
        },
      }))))),
      spread && part(t('Ausstrahlung'), h('div', { class: 'chips' }, ...places(finding.to, (ids) => edit('', () => { finding.to = finding.to.filter((id) => !ids.includes(id)); })),
        chip('to', finding.to.length ? t('weiterer Pfeil') : t('Pfeil einzeichnen'), picking === 'to', () => { picking = picking === 'to' ? undefined : 'to'; paint(); }, ICONS.arrow))),
      h('label', {}, h('span', { class: 'legend' }, t('Anmerkung')), h('input', {
        class: 'field', 'data-key': 'note', maxlength: 300, placeholder: t('z. B. seit 3 Tagen'), value: finding.note,
        input: (event: Event) => { const { value } = event.target as HTMLInputElement; change('note', () => { finding.note = value; }); paintList(); paintOut(); paintTools(); },
      })));
    card.replaceChildren(inner);
    if (focus) card.querySelector<HTMLElement>(`[data-key="${CSS.escape(focus)}"]`)?.focus();
  }

  function paintList(): void {
    const rows = findings().filter(({ finding }) => finding !== active || !editable);
    list.replaceChildren(...rows.map(({ finding, number }) => h('button', { type: 'button', class: 'row', style: `--c:${colourOf(finding)}`, click: () => { active = finding; kind = finding.kind; picking = undefined; paint(); } }, h('span', { class: 'num' }, String(number)), h('span', {}, lineOf(finding)))),
      ...(entries.some(isFinding) ? [] : [h('div', { class: 'empty' }, h('b', {}, editable ? t('Stelle auf dem Körper antippen') : t('Keine Befunde eingezeichnet')), ...(editable ? [t('Mit gedrückter Maus lassen sich mehrere Regionen auf einmal überstreichen. Kopf, Hände und Füße vergrößern sich beim Antippen.')] : []))]));
  }
  function paintKinds(): void {
    kinds.replaceChildren(...(editable ? KINDS.map((entry) => h('button', { type: 'button', class: 'kind', style: `--c:${colourOf({ kind: entry.id })}`, 'aria-pressed': String(entry.id === kind), 'data-kind': entry.id, click: () => {
      kind = entry.id; if (active?.kind !== kind) active = undefined; picking = undefined; paint();
      kinds.querySelector<HTMLElement>(`[data-kind="${kind}"]`)?.focus();
    } }, h('i'), entry.name)) : []));
    kinds.hidden = !editable;
  }
  function paintOut(): void {
    if (!editable) { out.replaceChildren(...(status ? [h('div', { class: `status ${status.tone}` }, status.text)] : [])); return; }
    const lines = entries.map((entry) => h('span', { class: isFinding(entry) ? '' : 'own' }, isFinding(entry) ? lineOf(entry) : entry));
    const select = mode === 'edit' && h('select', { class: 'field', 'aria-label': t('Feld im Formular'), change: (event: Event) => void choose((event.target as HTMLSelectElement).value) },
      ...(target ? [] : [h('option', { value: '' }, t('Bitte Feld wählen …'))]), ...fields.map((entry) => h('option', { value: entry.id, selected: entry === target }, entry.label)));
    out.replaceChildren(h('div', { class: 'out' }, h('p', { class: 'legend', style: 'margin:0' }, mode === 'try' ? t('Dieser Text stünde im Formular') : t('Schreibt in dieses Feld')), select,
      lines.length > 0 && h('pre', {}, ...lines.flatMap((line, index) => (index ? ['\n', line] : [line]))),
      mode === 'edit' && !target && entries.length > 0 ? h('div', { class: 'status bad' }, t('Noch nicht im Formular: Bitte oben ein Feld wählen.'))
        : status && h('div', { class: `status ${status.tone}`, role: 'status' }, status.tone === 'good' && icon(ICONS.check, 14), status.text)));
  }
  function paint(): void { paintBody(); paintTools(); paintKinds(); paintCard(); paintList(); paintOut(); }

  function open(): void {
    app.className = `app${editable ? '' : ' is-read'}`;
    panel.append(kinds, card, list, out);
    app.replaceChildren(stage, panel);
    paint();
  }
  if (mode === 'edit' && !target) {
    app.className = '';
    app.replaceChildren(h('div', { class: 'closed' }, h('span', {}, t('Stellen auf einer Körperzeichnung markieren und als Text übernehmen.')), h('button', { type: 'button', class: 'plainbtn', click: open }, t('Öffnen'))));
  } else open();
}

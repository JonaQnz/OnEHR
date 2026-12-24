import { createContext } from 'react';

export const CanvasDrop = createContext(null);

const isGroup = item => item?.element === 'FieldSet';
const isContainer = item => item?.isContainer || isGroup(item) || /ColumnRow$/.test(item?.element);

// Resolve the target against the current tree. Never interpret a local slot as a root index.
export function resolveDrop(byId, drag, target) {
  const source = drag.onCreate ? drag.data : byId.get(drag.id);
  const anchor = byId.get(target.anchorId);
  if (!source || (target.anchorId && !anchor) || source.custom_metadata?.protectedRoot) return null;
  const parentId = anchor ? anchor.parentId : target.parentId;
  const parent = byId.get(parentId);
  if (parentId && !Array.isArray(parent?.childItems)) return null;
  const seen = new Set([source.id].filter(Boolean));
  if (anchor && (seen.has(anchor.id) || anchor.custom_metadata?.protectedRoot)) return null;
  let ancestor = parent;
  while (ancestor) {
    if (seen.has(ancestor.id)) return null;
    seen.add(ancestor.id);
    if (!ancestor.parentId) break;
    ancestor = byId.get(ancestor.parentId);
    if (!ancestor) return null;
  }
  if (!parent) return { anchor, after: target.after };
  const slot = anchor ? parent.childItems.indexOf(anchor.id) : target.col;
  if (!Number.isInteger(slot) || slot < 0 || slot >= parent.childItems.length) return null;
  if (isGroup(parent)) return { parent, anchor, after: target.after };
  const occupied = parent.childItems[slot];
  if (isContainer(source) || (occupied && occupied === source.id)) return null;
  if (occupied && (drag.onCreate || source.parentId !== parent.id || !parent.childItems.includes(source.id))) return null;
  return { parent, slot, occupied };
}

export function applyDrop(items, drag, target) {
  const byId = new Map(items.map(item => [item.id, item]));
  const destination = resolveDrop(byId, drag, target);
  if (!destination || byId.size !== items.length) return null;
  const { parent, anchor, after, slot, occupied } = destination;
  const created = drag.onCreate ? drag.onCreate(drag.data) : byId.get(drag.id);
  const [source, ...children] = Array.isArray(created) ? created : [created];
  if (!source?.id || (drag.onCreate && byId.has(source.id))) return null;
  if (drag.onCreate) {
    for (const entry of [source, ...children]) {
      if (!entry.id || byId.has(entry.id)) return null;
      byId.set(entry.id, entry);
    }
  }
  if (isGroup(source) && !source.childItems) {
    byId.set(source.id, { ...source, isContainer: true, childItems: [null] });
  }
  const roots = items.filter(item => !item.parentId).map(item => item.id);
  const original = [...roots];
  const old = byId.get(source.parentId);
  if (source.parentId && !old?.childItems?.includes(source.id)) return null;
  const slots = new Map();
  for (const container of new Set([old, parent])) {
    if (!container) continue;
    const ids = container.childItems.map(id => id === source.id ? null : id);
    slots.set(container.id, isGroup(container) ? ids.filter(Boolean) : ids);
  }
  if (roots.includes(source.id)) roots.splice(roots.indexOf(source.id), 1);
  if (parent && !isGroup(parent)) {
    const ids = slots.get(parent.id);
    if (occupied) ids[parent.childItems.indexOf(source.id)] = occupied;
    ids[slot] = source.id;
  } else {
    const ids = parent ? slots.get(parent.id) : roots;
    const index = anchor ? ids.indexOf(anchor.id) : ids.length;
    if (index < 0) return null;
    ids.splice(index + (anchor && after ? 1 : 0), 0, source.id);
  }
  if (!parent) {
    const root = { ...byId.get(source.id) };
    delete root.parentId;
    delete root.parentIndex;
    delete root.col;
    byId.set(root.id, root);
  }
  let changed = original.length !== roots.length || original.some((id, i) => roots[i] !== id);
  for (const [id, ids] of slots) {
    const container = byId.get(id);
    if (isGroup(container)) ids.push(null);
    if (ids.length !== container.childItems.length || ids.some((key, i) => key !== container.childItems[i])) changed = true;
    byId.set(id, { ...container, childItems: ids });
    for (const [col, key] of ids.entries()) {
      if (!key) continue;
      const child = byId.get(key);
      if (!child) return null;
      const next = { ...child, parentId: id, col };
      delete next.parentIndex;
      byId.set(key, next);
    }
  }
  if (!changed) return null;
  return {
    droppedId: source.id,
    items: [...roots.map(id => byId.get(id)), ...Array.from(byId.values()).filter(item => item.parentId)],
  };
}

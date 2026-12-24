// Slots and the three classes of asset: real (the game's own file), placeholder (copied one-way
// to the game's path) and design-only (never reaches the game).
import path from 'node:path';
import { sha } from './format.js';
import { handlerContext, handlerFor, loadHandlers } from './handlers.js';

export const CLASSES = ['real', 'placeholder', 'design-only'];
export const ORIGINS = ['human', 'ai', 'unknown'];

const PLACEHOLDERS = 'design/assets/placeholders';
const LIBRARY = 'design/assets/library';
const DEPRECATED = `${LIBRARY}/deprecated`;

export function gamePath(p, node, slotName) {
  const held = node.meta.slots?.[slotName];
  if (held?.path && held.class === 'real') return held.path;
  if (held?.target) return held.target;
  const rule = p.kinds[node.meta.kind]?.slots?.[slotName]?.path;
  return rule ? rule.replace('{id}', node.id) : null;
}

const fileHash = (p, rel) => sha(p.store.readBuffer(rel)).slice(0, 16);

function retire(p, rel) {
  if (!p.store.exists(rel)) return null;
  const ext = path.extname(rel);
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const to = `${DEPRECATED}/${path.basename(rel, ext)}-${stamp}${ext}`;
  p.store.copy(rel, to);
  return to;
}

// Puts a file into a slot. What it replaces is kept, unless only a placeholder's copy is overwritten.
export async function fillSlot(p, node, slotName, { cls, buffer, origin = 'unknown', meta = {} }) {
  if (!CLASSES.includes(cls) || cls === 'design-only') throw new Error(`a slot holds a real asset or a placeholder, not ${cls}`);
  if (!ORIGINS.includes(origin)) throw new Error(`origin must be one of ${ORIGINS.join(', ')}`);
  const target = gamePath(p, node, slotName);
  if (!target) throw new Error(`${node.meta.kind} has no path rule for a slot called ${slotName}`);
  const before = node.meta.slots?.[slotName];
  let retired = null;
  if (before?.class === 'real' || (!before && p.store.exists(target))) retired = retire(p, target);
  node.meta.slots ||= {};
  if (cls === 'real') {
    p.store.write(target, buffer);
    node.meta.slots[slotName] = { class: 'real', path: target, origin };
  } else {
    const source = `${PLACEHOLDERS}/${node.id}-${slotName}${path.extname(target)}`;
    p.store.write(source, buffer);
    p.store.write(target, buffer);
    node.meta.slots[slotName] = { class: 'placeholder', source, target, origin, deployed: sha(buffer).slice(0, 16) };
  }
  const handlers = await loadHandlers(p);
  const context = handlerContext(p);
  const asset = { path: target, class: cls };
  handlerFor(handlers, asset, context)?.upload?.(asset, meta, context);
  return { target, retired };
}

export function addToLibrary(p, node, filename, buffer, { origin = 'unknown', note } = {}) {
  const base = path.basename(filename);
  const rel = `${LIBRARY}/${node ? `${node.id}/` : 'inbox/'}${base}`;
  p.store.write(rel, buffer);
  if (node) {
    node.meta.library ||= [];
    if (!node.meta.library.some((a) => a.path === rel)) node.meta.library.push({ path: rel, origin, ...(note ? { note } : {}) });
  }
  return rel;
}

// Selecting an asset from the design library as the one the game uses.
export async function promote(p, node, slotName, rel, opts = {}) {
  return fillSlot(p, node, slotName, { cls: 'real', buffer: p.store.readBuffer(rel), origin: opts.origin || node.meta.library?.find((a) => a.path === rel)?.origin || 'unknown', meta: opts.meta });
}

export function assetsOf(node) {
  const out = [];
  for (const [slot, held] of Object.entries(node.meta.slots || {})) {
    if (held.none) continue;
    out.push({ slot, class: held.class, path: held.class === 'placeholder' ? held.source : held.path, target: held.target, origin: held.origin, deployed: held.deployed });
  }
  for (const a of node.meta.library || []) out.push({ class: 'design-only', path: a.path, origin: a.origin, note: a.note });
  return out;
}

export function slotProblems(p, node) {
  const problems = [];
  const kind = p.kinds[node.meta.kind];
  for (const [name, rule] of Object.entries(kind?.slots || {})) {
    const held = node.meta.slots?.[name];
    if (!held && !rule.optional) problems.push({ code: 'slot-missing', slot: name, message: `${node.id} has nothing in its ${name} slot` });
  }
  for (const [name, held] of Object.entries(node.meta.slots || {})) {
    if (held.none) continue;
    const rel = held.class === 'placeholder' ? held.source : held.path;
    if (!rel || !p.store.exists(rel)) problems.push({ code: 'asset-missing', slot: name, message: `${node.id}'s ${name} points at ${rel}, which doesn't exist` });
    if (held.class === 'placeholder') {
      if (!p.store.exists(held.target)) problems.push({ code: 'asset-missing', slot: name, message: `${node.id}'s placeholder should be at ${held.target}` });
      else if (fileHash(p, held.target) !== held.deployed) problems.push({ code: 'placeholder-replaced', slot: name, message: `${held.target} has changed since ${node.id}'s placeholder was copied there. Is it now the real asset?` });
    }
    if (!ORIGINS.includes(held.origin)) problems.push({ code: 'origin', slot: name, message: `${node.id}'s ${name} has the origin ${held.origin}` });
  }
  return problems;
}

// Files in the game's asset folders that no node claims.
export function unassigned(p) {
  const claimed = new Set();
  for (const node of p.nodes.values()) {
    for (const held of Object.values(node.meta.slots || {})) {
      if (held.path) claimed.add(held.path);
      if (held.target) claimed.add(held.target);
    }
  }
  const ignore = (p.config.assets.ignore || []).map((g) => new RegExp(`^${g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '.*')}$`));
  const found = [];
  for (const root of p.config.assets.roots) {
    for (const f of p.store.list(root)) {
      if (claimed.has(f) || f.endsWith('.red') || ignore.some((r) => r.test(f))) continue;
      found.push(f);
    }
  }
  return found;
}

// What an agent can read about an asset that it can't open.
export async function describeAsset(p, rel) {
  const handlers = await loadHandlers(p);
  const context = handlerContext(p);
  const asset = { path: rel };
  const handler = handlerFor(handlers, asset, context);
  return { handler: handler.id, ...(handler.describe?.(asset, context) || {}) };
}

// The asset as the UI needs it: which handler draws it, and with what.
export function assetView(asset, handlers, context) {
  const handler = handlerFor(handlers, asset, context);
  // The version goes in the picture's URL, so it's only fetched again when the file changes.
  const version = context.store.exists(asset.path) ? Math.round(context.store.stat(asset.path).mtimeMs) : 0;
  return { ...asset, handler: handler.id, version, meta: handler.meta?.(asset, context) };
}

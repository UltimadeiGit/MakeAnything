// The concept graph. It stays on the page while nodes open beside it, and keeps its elements between
// updates, so that whatever changes can move from where it is instead of the whole picture being redrawn.
// It's laid out as a tree, left to right, along `part-of` links. Other links show for the node you point at.
import { h, state, nodeLink, kindColor, icon, assetUrl } from './lib.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, v);
  kids.flat().forEach((c) => c && el.append(c));
  return el;
};

const BOX = { w: 212, h: 46 };
const STEP = { x: BOX.w + 64, y: BOX.h + 10 };
const GRID = { most: 12, gap: 18, pad: 12 }; // leaves beyond `most` wrap into columns inside a frame
const DURATION = 480;
const GROUP = '@kind/'; // nodes with no parent and no children are gathered under one of these per kind
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (t) => 1 - (1 - t) ** 3;
const lerp = (a, b, t) => a + (b - a) * t;

const saved = {
  key: (k) => `mk.graph.${state.data.project.name}.${k}`,
  read(k) {
    try { return JSON.parse(localStorage.getItem(this.key(k))); } catch { return null; }
  },
  write(k, v) { localStorage.setItem(this.key(k), JSON.stringify(v)); },
};

let pane = null;
let svg = null;
let camera = null;
let frameLayer = null;
let edgeLayer = null;
let nodeLayer = null;
let countEl = null;
let legendEl = null;
let searchList = null;
let linksButton = null;

let collapsed = null;
let hiddenKinds = new Set();
let showLinks = false;
let view = { x: 0, y: 0, k: 0.8 };

const nodes = new Map(); // id -> { g, data, at: {x,y,o,s}, home: {x,y}, leaving, ... }
const edges = new Map(); // key -> { g, path, label, from, to, type, tree, o, leaving }
const frames = new Map(); // parent id -> { rect, kids, o, leaving }
let leads = new Map(); // parent id -> the one child whose line stands for a framed family
let selected = null;
let hovered = null;
let placed = false;
let anim = null;
let cameraAnim = null;
let width = 0;

// --- what is showing -------------------------------------------------------------------------------

const plural = (word) => (/[^aeiou]y$/i.test(word) ? `${word.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/i.test(word) ? `${word}es` : `${word}s`);

// The nodes, with a stand-in group for each kind's loose nodes, so that they don't float about alone.
let familyCache = null;
function family() {
  if (familyCache?.data === state.data) return familyCache;
  const real = state.data.nodes;
  const byId = new Map(real.map((n) => [n.id, n]));
  const hasKids = new Set(real.filter((n) => n.parent && byId.has(n.parent)).map((n) => n.parent));
  const loose = real.filter((n) => !(n.parent && byId.has(n.parent)) && !hasKids.has(n.id));
  const groups = [];
  const parentOf = new Map(real.map((n) => [n.id, n.parent && byId.has(n.parent) ? n.parent : null]));
  for (const kind of state.data.kinds) {
    const mine = loose.filter((n) => n.kind === kind.id);
    if (mine.length < 2) continue;
    const id = `${GROUP}${kind.id}`;
    groups.push({ id, kind: kind.id, title: plural(kind.title || kind.id), virtual: true, links: [], assets: [], status: 'live' });
    for (const n of mine) parentOf.set(n.id, id);
  }
  const all = [...real, ...groups];
  const every = new Map(all.map((n) => [n.id, n]));
  const children = new Map();
  for (const n of all) {
    const up = parentOf.get(n.id);
    if (up) children.set(up, [...(children.get(up) || []), n.id]);
  }
  familyCache = { data: state.data, all, byId: every, children, parentOf };
  return familyCache;
}

// What stands in for a node: the outermost folded group that it's inside, or itself.
function standIn(id, f) {
  let result = id;
  const seen = new Set([id]);
  for (let up = f.parentOf.get(id); up && !seen.has(up); up = f.parentOf.get(up)) {
    seen.add(up);
    if (collapsed.has(up)) result = up;
  }
  return result;
}

function ancestors(id, f) {
  const out = [];
  const seen = new Set([id]);
  for (let up = f.parentOf.get(id); up && !seen.has(up); up = f.parentOf.get(up)) {
    seen.add(up);
    out.push(up);
  }
  return out;
}

function wanted() {
  const f = family();
  if (!collapsed) {
    const held = saved.read('collapsed');
    // Only the top of each tree starts open. A hundred boxes at once help nobody.
    collapsed = new Set(held || [...f.children.keys()].filter((id) => f.parentOf.get(id)));
    hiddenKinds = new Set(saved.read('hiddenKinds') || []);
    showLinks = !!saved.read('showLinks');
  }
  const visible = f.all.filter((n) => !hiddenKinds.has(n.kind) && standIn(n.id, f) === n.id);
  const shown = new Set(visible.map((n) => n.id));
  const links = new Map();
  const add = (from, to, type, tree) => {
    if (from === to || !shown.has(from) || !shown.has(to)) return;
    const key = `${from}|${to}|${type}`;
    if (!links.has(key) || tree) links.set(key, { key, from, to, type, tree });
  };
  for (const n of f.all) {
    const up = f.parentOf.get(n.id);
    // A node's place in the tree is a line too, even when it's only in a group of its kind.
    if (up) add(n.id, up, n.virtual || up.startsWith(GROUP) ? 'in-group' : 'part-of', true);
    for (const link of n.links) {
      if (!f.byId.has(link.to) || (link.type === 'part-of' && link.to === up)) continue;
      add(standIn(n.id, f), standIn(link.to, f), link.type, false);
    }
  }
  return { visible, shown, links, f };
}

// --- where things go -------------------------------------------------------------------------------

// A tidy tree: each depth is a column, and a parent sits in the middle of what's under it. A family of
// many leaves wraps into a grid, so that it's as wide as it needs to be and no taller.
function layout(visible, f) {
  const shown = new Set(visible.map((n) => n.id));
  const kidsOf = new Map();
  const roots = [];
  for (const n of visible) {
    const up = f.parentOf.get(n.id);
    if (up && shown.has(up)) kidsOf.set(up, [...(kidsOf.get(up) || []), n]);
    else roots.push(n);
  }
  const size = (n) => (kidsOf.get(n.id) || []).length;
  const order = (a, b) => (size(b) > 0) - (size(a) > 0) || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title);
  roots.sort((a, b) => !!a.virtual - !!b.virtual || size(b) - size(a) || order(a, b));
  const pos = new Map();
  const grids = new Map();
  const lead = new Map();

  const place = (n, x, top) => {
    const kids = (kidsOf.get(n.id) || []).sort(order);
    if (!kids.length) {
      pos.set(n.id, { x, y: top + STEP.y / 2 });
      return STEP.y;
    }
    let height = 0;
    if (kids.length > GRID.most && kids.every((k) => !size(k))) {
      const cols = Math.ceil(kids.length / GRID.most);
      const rows = Math.ceil(kids.length / cols);
      kids.forEach((k, i) => pos.set(k.id, { x: x + STEP.x + GRID.pad + Math.floor(i / rows) * (BOX.w + GRID.gap), y: top + GRID.pad + (i % rows) * STEP.y + STEP.y / 2 }));
      height = rows * STEP.y + GRID.pad * 2;
      grids.set(n.id, kids.map((k) => k.id));
      lead.set(n.id, kids[0].id);
    } else {
      for (const k of kids) height += place(k, x + STEP.x, top + height) + (size(k) ? 14 : 0);
      height -= size(kids.at(-1)) ? 14 : 0;
    }
    const ys = kids.map((k) => pos.get(k.id).y);
    pos.set(n.id, { x, y: grids.has(n.id) ? top + height / 2 : (Math.min(...ys) + Math.max(...ys)) / 2 });
    return Math.max(height, STEP.y);
  };
  let top = 0;
  for (const r of roots) top += place(r, 0, top) + 36;
  return { pos, grids, lead };
}

// --- drawing ---------------------------------------------------------------------------------------

function thumbnail(n) {
  const art = n.assets.find((a) => a.slot && a.path && /\.png$/i.test(a.path));
  if (!art) return null;
  const size = 30;
  const frame = art.meta?.width;
  const sheet = art.meta?.sheet;
  const href = assetUrl(art);
  const x = -BOX.w / 2 + 8;
  const y = -size / 2;
  if (frame && sheet) {
    return s('svg', { x, y, width: size, height: size, viewBox: `0 0 ${frame} ${sheet.height}`, class: 'g-thumb' }, s('image', { href, width: sheet.width, height: sheet.height, style: 'image-rendering: pixelated' }));
  }
  return s('image', { href, x, y, width: size, height: size, class: 'g-thumb', style: 'image-rendering: pixelated' });
}

function clip(text, most) {
  return text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;
}

function paint(entry, n, kids, root) {
  const { parts } = entry;
  entry.data = n;
  const hub = kids.length > 0;
  const thumbKey = n.assets.find((a) => a.slot)?.version ?? '';
  if (entry.thumbKey !== thumbKey) {
    parts.thumb?.remove();
    parts.thumb = thumbnail(n);
    if (parts.thumb) entry.g.insertBefore(parts.thumb, parts.title);
    entry.thumbKey = thumbKey;
  }
  const left = -BOX.w / 2 + (parts.thumb ? 46 : 15);
  const room = (hub ? 21 : 27) + (parts.thumb ? 0 : 4);
  parts.title.setAttribute('x', left);
  parts.sub.setAttribute('x', left);
  parts.title.textContent = clip(n.title, room);
  const kind = state.data.kinds.find((k) => k.id === n.kind)?.title || n.kind;
  const folded = collapsed.has(n.id);
  parts.sub.textContent = n.virtual ? `${kids.length} with no parent` : hub ? `${kind} · ${kids.length} inside` : kind;
  parts.tip.textContent = n.virtual ? `Every ${kind.toLowerCase()} that isn't part of anything` : n.title;
  parts.stripe.setAttribute('fill', kindColor(n.kind));
  parts.toggle.style.display = hub ? '' : 'none';
  parts.chevron.setAttribute('transform', `translate(${BOX.w / 2 - 17} 0) rotate(${folded ? 0 : 180})`);
  entry.g.classList.toggle('hub', hub);
  entry.g.classList.toggle('root', root);
  entry.g.classList.toggle('group', !!n.virtual);
  entry.g.classList.toggle('flagged', n.flagsOpen > 0);
  entry.g.classList.toggle('draft', n.status === 'draft');
  entry.g.setAttribute('aria-label', `${n.title}, ${n.virtual ? 'group' : kind}${hub ? `, ${kids.length} inside, ${folded ? 'folded' : 'unfolded'}` : ''}${n.flagsOpen ? ', has a desync warning' : ''}`);
}

function makeNode(n) {
  const title = s('text', { class: 'g-title', y: -2 });
  const sub = s('text', { class: 'g-sub', y: 13 });
  const tip = s('title');
  const stripe = s('rect', { class: 'g-stripe', x: -BOX.w / 2, y: -BOX.h / 2 + 9, width: 3, height: BOX.h - 18, rx: 1.5 });
  const chevron = s('path', { class: 'g-chev', d: 'M-3 -5 L3 0 L-3 5' });
  const toggle = s('g', { class: 'g-toggle' }, s('rect', { x: BOX.w / 2 - 34, y: -BOX.h / 2, width: 34, height: BOX.h, fill: 'transparent' }), chevron);
  const g = s('g', { class: 'g-node', tabindex: 0, role: 'button', 'data-id': n.id }, tip, s('rect', { class: 'g-box', x: -BOX.w / 2, y: -BOX.h / 2, width: BOX.w, height: BOX.h, rx: 10 }), stripe, title, sub, toggle);
  const entry = { g, parts: { title, sub, tip, stripe, toggle, chevron, thumb: null }, at: null, home: null };
  // A group of a kind has no page of its own, so the whole box folds it.
  const open = () => (n.virtual ? flip(n.id) : (location.hash = nodeLink(n.id)));

  let press = null;
  toggle.addEventListener('pointerdown', (e) => e.stopPropagation());
  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    flip(n.id);
  });
  // Dragging a box moves the view, as dragging the background does. Only a click opens it.
  g.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    press = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
    g.setPointerCapture(e.pointerId);
  });
  g.addEventListener('pointermove', (e) => {
    if (!press) return;
    const dx = e.clientX - press.sx;
    const dy = e.clientY - press.sy;
    if (Math.abs(dx) + Math.abs(dy) > 4) press.moved = true;
    if (!press.moved) return;
    stopCamera();
    view.x = press.vx + dx;
    view.y = press.vy + dy;
    applyCamera();
  });
  g.addEventListener('pointerup', () => {
    if (!press) return;
    const { moved } = press;
    press = null;
    if (!moved) open();
  });
  g.addEventListener('pointerenter', () => { hovered = n.id; highlight(); });
  g.addEventListener('pointerleave', () => { if (hovered === n.id) hovered = null; highlight(); });
  g.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') open();
    if ((e.key === ' ' || e.key === 'ArrowRight' || e.key === 'ArrowLeft') && entry.g.classList.contains('hub')) {
      e.preventDefault();
      if ((e.key === 'ArrowRight') === collapsed.has(n.id) || e.key === ' ') flip(n.id);
    }
  });
  return entry;
}

function makeEdge(link) {
  const path = s('path', { class: 'g-line' });
  const label = s('text', { class: 'g-link-label' });
  label.textContent = state.data.linkTypes[link.type]?.title || link.type.replace(/-/g, ' ');
  const g = s('g', { class: `g-edge ${link.type} ${link.tree ? 'tree' : 'cross'}` }, path, label);
  return { ...link, g, path, label, o: 0 };
}

function place(entry) {
  const { x, y, o, s: scale } = entry.at;
  entry.g.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`);
  entry.g.style.opacity = o;
}

// Where a framed family's box is now, from where its members are now, so it moves with them.
function frameBox(kids) {
  const at = kids.map((id) => nodes.get(id)?.at).filter(Boolean);
  if (!at.length) return null;
  const x0 = Math.min(...at.map((p) => p.x)) - BOX.w / 2 - GRID.pad;
  const x1 = Math.max(...at.map((p) => p.x)) + BOX.w / 2 + GRID.pad;
  const y0 = Math.min(...at.map((p) => p.y)) - BOX.h / 2 - GRID.pad + 2;
  const y1 = Math.max(...at.map((p) => p.y)) + BOX.h / 2 + GRID.pad - 2;
  return { x0, x1, y0, y1 };
}

function drawEdges() {
  for (const f of frames.values()) {
    const b = frameBox(f.kids);
    if (!b) continue;
    f.rect.setAttribute('x', b.x0);
    f.rect.setAttribute('y', b.y0);
    f.rect.setAttribute('width', b.x1 - b.x0);
    f.rect.setAttribute('height', b.y1 - b.y0);
    f.rect.style.opacity = f.o;
    f.box = b;
  }
  for (const e of edges.values()) {
    const a = nodes.get(e.from)?.at;
    const b = nodes.get(e.to)?.at;
    if (!a || !b) continue;
    e.g.style.opacity = e.o;
    if (e.tree) {
      // From the parent's right side to the child's left, or to the frame its family is in.
      const framed = frames.get(e.to);
      if (framed && !framed.leaving && framed.kids.includes(e.from) && leads.get(e.to) !== e.from) {
        e.path.setAttribute('d', '');
        continue;
      }
      const x0 = b.x + BOX.w / 2;
      const y0 = b.y;
      const x1 = framed?.box && framed.kids.includes(e.from) ? framed.box.x0 : a.x - BOX.w / 2;
      const y1 = framed?.box && framed.kids.includes(e.from) ? (framed.box.y0 + framed.box.y1) / 2 : a.y;
      const mid = (x0 + x1) / 2;
      e.path.setAttribute('d', `M${x0} ${y0} C${mid} ${y0} ${mid} ${y1} ${x1} ${y1}`);
      continue;
    }
    // Other links arc clear of the tree's lines, so the two can be told apart.
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const bend = 0.18;
    const cx = mx - dy * bend;
    const cy = my + dx * bend;
    e.path.setAttribute('d', `M${a.x} ${a.y} Q${cx} ${cy} ${b.x} ${b.y}`);
    e.label.setAttribute('x', (a.x + 2 * cx + b.x) / 4);
    e.label.setAttribute('y', (a.y + 2 * cy + b.y) / 4 - 4);
  }
}

const applyCamera = () => {
  camera.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
  svg.style.setProperty('--grid', `${24 * view.k}px`);
  svg.style.backgroundPosition = `${view.x}px ${view.y}px`;
};

const stopCamera = () => {
  if (cameraAnim) cancelAnimationFrame(cameraAnim);
  cameraAnim = null;
};

// Boxes and the camera run separately, so that moving the view never strands a box halfway. A new
// set of moves starts from wherever everything has got to.
function animate(moves, targetView) {
  const span = calm() ? 0 : DURATION;
  if (moves.length) {
    if (anim) cancelAnimationFrame(anim);
    anim = null;
    const start = performance.now();
    const finish = () => {
      for (const m of moves) m.done?.();
      drawEdges();
      anim = null;
    };
    if (!span) finish();
    else {
      const frame = (now) => {
        let running = false;
        for (const m of moves) {
          const t = Math.min(1, Math.max(0, (now - start - (m.delay || 0)) / span));
          if (t < 1) running = true;
          m.step(ease(t));
        }
        drawEdges();
        if (running) anim = requestAnimationFrame(frame);
        else finish();
      };
      anim = requestAnimationFrame(frame);
    }
  }
  if (targetView) {
    stopCamera();
    if (!span) {
      view = { ...targetView };
      applyCamera();
      return;
    }
    const from = { ...view };
    const start = performance.now();
    const frame = (now) => {
      const t = ease(Math.min(1, (now - start) / span));
      view = { x: lerp(from.x, targetView.x, t), y: lerp(from.y, targetView.y, t), k: lerp(from.k, targetView.k, t) };
      applyCamera();
      cameraAnim = (now - start) < span ? requestAnimationFrame(frame) : null;
    };
    cameraAnim = requestAnimationFrame(frame);
  }
}

function fitView(points, { pad = 40, most = 1.15 } = {}) {
  const box = svg.getBoundingClientRect();
  if (!box.width || !points.length) return null;
  const x0 = Math.min(...points.map((p) => p.x)) - BOX.w / 2 - pad;
  const x1 = Math.max(...points.map((p) => p.x)) + BOX.w / 2 + pad;
  const y0 = Math.min(...points.map((p) => p.y)) - BOX.h / 2 - pad - 40;
  const y1 = Math.max(...points.map((p) => p.y)) + BOX.h / 2 + pad;
  const k = Math.min(most, box.width / (x1 - x0), box.height / (y1 - y0));
  return { k, x: box.width / 2 - (k * (x0 + x1)) / 2, y: box.height / 2 - (k * (y0 + y1)) / 2 };
}

// Only moves the camera if what should be seen isn't already in view.
function reveal(points) {
  const box = svg.getBoundingClientRect();
  if (!box.width || !points.length) return null;
  const inView = points.every((p) => {
    const x = p.x * view.k + view.x;
    const y = p.y * view.k + view.y;
    const w = (BOX.w / 2) * view.k;
    const hh = (BOX.h / 2) * view.k;
    return x - w > 8 && x + w < box.width - 8 && y - hh > 48 && y + hh < box.height - 8;
  });
  if (inView) return null;
  const target = fitView(points, { most: Math.max(view.k, 0.62) });
  return target && { ...target, k: Math.max(target.k, 0.5) };
}

// --- keeping up ------------------------------------------------------------------------------------

// The node you point at, or else the open one, shows its links and the way up to its root.
function highlight() {
  const focus = hovered && nodes.has(hovered) ? hovered : selected;
  const near = new Set();
  const path = new Set();
  const f = family();
  if (focus) for (let id = focus; id; id = f.parentOf.get(id)) path.add(id);
  for (const e of edges.values()) {
    const on = !e.leaving && (e.from === focus || e.to === focus);
    const trail = e.tree && path.has(e.from) && path.has(e.to);
    e.g.classList.toggle('on', on);
    e.g.classList.toggle('trail', trail && !on);
    if (on) {
      near.add(e.from);
      near.add(e.to);
    }
  }
  svg.classList.toggle('has-selection', !!focus && nodes.has(focus) && !nodes.get(focus).leaving);
  svg.classList.toggle('show-links', showLinks);
  for (const [id, entry] of nodes) {
    entry.g.classList.toggle('selected', id === selected);
    entry.g.classList.toggle('hovered', id === hovered);
    entry.g.classList.toggle('near', near.has(id) || path.has(id));
    entry.g.setAttribute('aria-current', id === selected ? 'true' : 'false');
  }
}

function sync({ focus } = {}) {
  if (!pane) return;
  const { visible, shown, links, f } = wanted();
  const first = !placed;

  // Where each newcomer comes out of, and where each leaver goes into.
  const originOf = new Map();
  for (const n of visible) {
    if (nodes.has(n.id) && !nodes.get(n.id).leaving) continue;
    originOf.set(n.id, ancestors(n.id, f).find((a) => nodes.has(a) && !nodes.get(a).leaving && shown.has(a)) || null);
  }

  const { pos: targets, grids, lead } = layout(visible, f);
  leads = lead;
  const moves = [];
  const opening = [];
  let order = 0;
  const roots = new Set(visible.filter((n) => !f.parentOf.get(n.id) || !shown.has(f.parentOf.get(n.id))).map((n) => n.id));

  for (const n of visible) {
    let entry = nodes.get(n.id);
    const to = targets.get(n.id);
    const origin = originOf.get(n.id);
    const fresh = !entry;
    if (fresh) {
      entry = makeNode(n);
      nodes.set(n.id, entry);
      nodeLayer.append(entry.g);
      const from = origin ? nodes.get(origin).at : to;
      entry.at = { x: from.x, y: from.y, o: first ? 1 : 0, s: first ? 1 : 0.55 };
    }
    entry.leaving = false;
    entry.home = { x: to.x, y: to.y };
    paint(entry, n, f.children.get(n.id) || [], roots.has(n.id));
    if (origin && (fresh || originOf.has(n.id))) opening.push(to);
    const a = { ...entry.at };
    const delay = fresh && origin ? Math.min(order++ * 10, 160) : 0;
    moves.push({
      delay,
      step(t) {
        entry.at.x = lerp(a.x, to.x, t);
        entry.at.y = lerp(a.y, to.y, t);
        entry.at.o = lerp(a.o, 1, t);
        entry.at.s = lerp(a.s, 1, t);
        place(entry);
      },
      done() {
        entry.at = { x: to.x, y: to.y, o: 1, s: 1 };
        place(entry);
      },
    });
  }

  // Whatever is folded away shrinks into what now stands for it.
  for (const [id, entry] of nodes) {
    if (shown.has(id)) continue;
    entry.leaving = true;
    const into = standIn(id, f);
    const dest = targets.get(into) || entry.at;
    const a = { ...entry.at };
    entry.g.style.pointerEvents = 'none';
    moves.push({
      step(t) {
        entry.at.x = lerp(a.x, dest.x, t);
        entry.at.y = lerp(a.y, dest.y, t);
        entry.at.o = lerp(a.o, 0, t);
        entry.at.s = lerp(a.s, 0.55, t);
        place(entry);
      },
      done() {
        if (!entry.leaving) return;
        entry.g.remove();
        nodes.delete(id);
        highlight();
      },
    });
  }
  for (const n of visible) nodes.get(n.id).g.style.pointerEvents = '';

  // Frames around big families fade with them.
  for (const [parent, kids] of grids) {
    let fr = frames.get(parent);
    if (!fr) {
      fr = { rect: s('rect', { class: 'g-frame', rx: 14 }), o: first ? 1 : 0 };
      frames.set(parent, fr);
      frameLayer.append(fr.rect);
    }
    fr.kids = kids;
    fr.leaving = false;
    const from = fr.o;
    const line = fr;
    moves.push({ delay: first ? 0 : 60, step(t) { line.o = lerp(from, 1, t); }, done() { line.o = 1; } });
  }
  for (const [parent, fr] of frames) {
    if (grids.has(parent)) continue;
    fr.leaving = true;
    const from = fr.o;
    moves.push({
      step(t) { fr.o = lerp(from, 0, Math.min(1, t * 1.8)); },
      done() {
        if (!fr.leaving) return;
        fr.rect.remove();
        frames.delete(parent);
      },
    });
  }

  // Lines fade in once their ends are on their way, and out as they go.
  for (const [key, link] of links) {
    let e = edges.get(key);
    if (!e) {
      e = makeEdge(link);
      edges.set(key, e);
      edgeLayer.append(e.g);
      if (first) e.o = 1;
    }
    e.leaving = false;
    const line = e;
    const from = line.o;
    moves.push({ delay: first ? 0 : 90, step(t) { line.o = lerp(from, 1, t); }, done() { line.o = 1; } });
  }
  for (const [key, e] of edges) {
    if (links.has(key)) continue;
    e.leaving = true;
    const line = e;
    const from = line.o;
    moves.push({
      step(t) { line.o = lerp(from, 0, Math.min(1, t * 1.8)); },
      done() {
        if (!line.leaving) return;
        line.g.remove();
        edges.delete(key);
      },
    });
  }

  highlight();
  if (first) {
    placed = true;
    for (const m of moves) m.step(1);
    for (const m of moves) m.done?.();
    view = fitView(visible.map((n) => targets.get(n.id))) || view;
    applyCamera();
    drawEdges();
  } else {
    const show = focus ? [focus].map((id) => targets.get(id)).filter(Boolean) : opening;
    const alongside = focus ? [] : visible.filter((n) => originOf.get(n.id)).map((n) => targets.get(originOf.get(n.id))).filter(Boolean);
    animate(moves, reveal([...show, ...alongside]));
  }

  countEl.textContent = `${visible.filter((n) => !n.virtual).length} of ${state.data.nodes.length} shown`;
  drawChrome();
}

function remember() {
  saved.write('collapsed', [...collapsed]);
  saved.write('hiddenKinds', [...hiddenKinds]);
  saved.write('showLinks', showLinks);
}

// The layout follows from what's folded, so folding again puts everything back where it was.
function flip(id) {
  if (collapsed.has(id)) collapsed.delete(id);
  else collapsed.add(id);
  remember();
  sync();
}

function drawChrome() {
  const { kinds, nodes: all } = state.data;
  const present = kinds.filter((k) => all.some((n) => n.kind === k.id));
  legendEl.replaceChildren(...present.map((k) => h('label', { class: 'legend-item', title: `Show or hide every ${k.title}` },
    h('input', { type: 'checkbox', checked: !hiddenKinds.has(k.id), onchange: (e) => {
      if (e.target.checked) hiddenKinds.delete(k.id);
      else hiddenKinds.add(k.id);
      remember();
      sync();
    } }), h('span', { class: 'legend-dot', style: { background: kindColor(k.id) } }), k.title, h('span', { class: 'faint' }, all.filter((n) => n.kind === k.id).length))));
  searchList.replaceChildren(...all.map((n) => h('option', { value: n.title })));
  linksButton.classList.toggle('active', showLinks);
  linksButton.setAttribute('aria-pressed', String(showLinks));
}

export const graph = {
  get ready() { return !!pane; },

  mount(el, { onHide }) {
    pane = el;
    frameLayer = s('g');
    edgeLayer = s('g');
    nodeLayer = s('g');
    camera = s('g', {}, frameLayer, edgeLayer, nodeLayer);
    svg = s('svg', { class: 'graph', role: 'group', 'aria-label': 'Concept graph' }, camera);
    legendEl = h('div', { class: 'legend' });
    countEl = h('span', { class: 'faint small' });
    searchList = h('datalist', { id: 'graph-nodes' });
    const search = h('input', { class: 'graph-search', type: 'search', placeholder: 'Find a node…', list: 'graph-nodes', 'aria-label': 'Find a node', onchange: (e) => {
      const hit = state.data.nodes.find((n) => n.title.toLowerCase() === e.target.value.trim().toLowerCase());
      if (hit) {
        location.hash = nodeLink(hit.id);
        e.target.value = '';
      }
    } });
    const tool = (name, label, fn) => h('button', { class: 'icon-button', title: label, 'aria-label': label, onclick: fn }, icon(name));
    linksButton = tool('link', 'Show every link, not only those of the node you point at', () => {
      showLinks = !showLinks;
      remember();
      drawChrome();
      highlight();
    });
    pane.append(svg, h('div', { class: 'graph-top' },
      h('div', { class: 'graph-float' }, legendEl),
      h('div', { class: 'graph-float row' }, search, searchList, linksButton,
        tool('unfold-vertical', 'Unfold everything', () => { collapsed = new Set(); remember(); sync(); }),
        tool('fold-vertical', 'Fold everything', () => { collapsed = new Set(family().children.keys()); remember(); sync(); }),
        h('button', { class: 'icon-button graph-hide', title: 'Hide the graph', 'aria-label': 'Hide the graph', onclick: onHide }, icon('panel-left')))),
    h('div', { class: 'graph-zoom graph-float' },
      tool('zoom-in', 'Zoom in', () => zoomBy(1.3)), tool('zoom-out', 'Zoom out', () => zoomBy(1 / 1.3)), tool('maximize', 'Fit everything', () => graph.fit())),
    h('div', { class: 'graph-foot' }, countEl));

    let pan = null;
    svg.addEventListener('pointerdown', (e) => {
      stopCamera();
      pan = { x: e.clientX - view.x, y: e.clientY - view.y };
      svg.classList.add('panning');
      svg.setPointerCapture(e.pointerId);
    });
    svg.addEventListener('pointermove', (e) => {
      if (!pan) return;
      view.x = e.clientX - pan.x;
      view.y = e.clientY - pan.y;
      applyCamera();
    });
    svg.addEventListener('pointerup', () => {
      pan = null;
      svg.classList.remove('panning');
    });
    svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const box = svg.getBoundingClientRect();
      // A trackpad's two-finger swipe pans; a wheel, or a pinch (which arrives with ctrl), zooms.
      if (!e.ctrlKey && e.deltaMode === 0 && Math.abs(e.deltaX) > 0.5) {
        stopCamera();
        view.x -= e.deltaX;
        view.y -= e.deltaY;
        applyCamera();
        return;
      }
      zoomAt(e.clientX - box.left, e.clientY - box.top, Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0012)));
    }, { passive: false });

    // Opening a node beside the graph shrinks it. Keep what was in the middle in the middle.
    new ResizeObserver(() => {
      const now = svg.getBoundingClientRect().width;
      if (!now) return;
      if (width && placed) {
        view.x += (now - width) / 2;
        applyCamera();
      }
      width = now;
    }).observe(svg);
  },

  sync() {
    if (!pane || !pane.offsetWidth) return;
    const first = !placed;
    sync();
    // A node was asked for before the graph could show it.
    if (first && selected) {
      const wantedId = selected;
      selected = null;
      this.select(wantedId);
      this.frameSelection();
    }
  },

  select(id) {
    if (selected === id) return;
    selected = id;
    if (!pane || !placed) return;
    if (!id) return highlight();
    const f = family();
    // Opening something inside a folded group unfolds its way there.
    const shut = ancestors(id, f).filter((a) => collapsed.has(a));
    if (shut.length) {
      shut.forEach((a) => collapsed.delete(a));
      remember();
      sync({ focus: id });
    } else if (nodes.has(id)) {
      highlight();
      const move = reveal([nodes.get(id).home]);
      if (move) animate([], move);
    }
  },

  fit() {
    const points = [...nodes.values()].filter((e) => !e.leaving).map((e) => e.home);
    const target = fitView(points);
    if (target) animate([], target);
  },

  // Beside a node the pane is small, so frame that node and what it's joined to, at a size you can read.
  frameSelection() {
    const here = nodes.get(selected);
    if (!here) return this.fit();
    const near = [...edges.values()].filter((e) => !e.leaving && (e.from === selected || e.to === selected)).map((e) => nodes.get(e.from === selected ? e.to : e.from)?.home).filter(Boolean);
    const target = fitView([here.home, ...near.slice(0, 12)], { most: 1 });
    if (!target) return null;
    const box = svg.getBoundingClientRect();
    const k = Math.max(target.k, 0.62);
    animate([], { k, x: box.width / 2 - here.home.x * k, y: box.height / 2 - here.home.y * k });
    return null;
  },
};

function zoomAt(mx, my, by) {
  stopCamera();
  const k = Math.min(2.5, Math.max(0.1, view.k * by));
  view.x = mx - ((mx - view.x) * k) / view.k;
  view.y = my - ((my - view.y) * k) / view.k;
  view.k = k;
  applyCamera();
}

function zoomBy(by) {
  const box = svg.getBoundingClientRect();
  const k = Math.min(2.5, Math.max(0.1, view.k * by));
  const mx = box.width / 2;
  const my = box.height / 2;
  animate([], { k, x: mx - ((mx - view.x) * k) / view.k, y: my - ((my - view.y) * k) / view.k });
}

// The concept graph. It stays on the page while nodes open beside it, and keeps its elements between
// updates, so that whatever changes can move from where it is instead of the whole picture being redrawn.
import { h, state, post, nodeLink, kindColor, icon, assetUrl } from './lib.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, v);
  kids.flat().forEach((c) => c && el.append(c));
  return el;
};

const BOX = { w: 178, h: 46 };
const DURATION = 480;
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (t) => 1 - (1 - t) ** 3;
const lerp = (a, b, t) => a + (b - a) * t;

function hash(text) {
  let n = 7;
  for (const c of text) n = (n * 33 + c.charCodeAt(0)) >>> 0;
  return n;
}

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
let edgeLayer = null;
let nodeLayer = null;
let countEl = null;
let legendEl = null;
let searchList = null;

let collapsed = null;
let hiddenKinds = new Set();
let view = { x: 0, y: 0, k: 0.8 };
let pins = {};

const nodes = new Map(); // id -> { g, data, at: {x,y,o,s}, home: {x,y}, leaving, ... }
const edges = new Map(); // key -> { g, path, label, from, to, type, o, leaving }
const memory = new Map(); // where a node last was, so that folding and unfolding returns it there
let selected = null;
let placed = false;
let anim = null;
let cameraAnim = null;
let width = 0;

// --- what is showing -------------------------------------------------------------------------------

function family() {
  const byId = new Map(state.data.nodes.map((n) => [n.id, n]));
  const children = new Map();
  for (const n of state.data.nodes) if (n.parent && byId.has(n.parent)) children.set(n.parent, [...(children.get(n.parent) || []), n.id]);
  return { byId, children };
}

// What stands in for a node: the outermost folded group that it's inside, or itself.
function standIn(id, byId) {
  let result = id;
  const seen = new Set([id]);
  for (let n = byId.get(id); n?.parent && byId.has(n.parent) && !seen.has(n.parent); n = byId.get(n.parent)) {
    seen.add(n.parent);
    if (collapsed.has(n.parent)) result = n.parent;
  }
  return result;
}

function ancestors(id, byId) {
  const out = [];
  const seen = new Set([id]);
  for (let n = byId.get(id); n?.parent && byId.has(n.parent) && !seen.has(n.parent); n = byId.get(n.parent)) {
    seen.add(n.parent);
    out.push(n.parent);
  }
  return out;
}

function wanted() {
  const { byId, children } = family();
  if (!collapsed) {
    const held = saved.read('collapsed');
    // Big families start folded, because a hundred boxes help nobody.
    collapsed = new Set(held || [...children.entries()].filter(([, c]) => c.length > 3).map(([id]) => id));
    hiddenKinds = new Set(saved.read('hiddenKinds') || []);
  }
  const visible = state.data.nodes.filter((n) => !hiddenKinds.has(n.kind) && standIn(n.id, byId) === n.id);
  const shown = new Set(visible.map((n) => n.id));
  const links = new Map();
  for (const n of state.data.nodes) {
    for (const link of n.links) {
      if (!byId.has(link.to)) continue;
      const from = standIn(n.id, byId);
      const to = standIn(link.to, byId);
      if (from === to || !shown.has(from) || !shown.has(to)) continue;
      links.set(`${from}|${to}|${link.type}`, { key: `${from}|${to}|${link.type}`, from, to, type: link.type });
    }
  }
  return { visible, shown, links, byId, children };
}

// --- where things go -------------------------------------------------------------------------------

// Children fan out from their parent, away from the middle of the picture.
function fan(parent, kids, middle) {
  const out = new Map();
  const base = Math.atan2(parent.y - middle.y, parent.x - middle.x);
  const outward = Number.isFinite(base) && (parent.x !== middle.x || parent.y !== middle.y) ? base : -Math.PI / 2;
  let i = 0;
  let ring = 0;
  while (i < kids.length) {
    const r = 150 + ring * 92;
    const room = Math.max(3, Math.floor((2 * Math.PI * r) / (BOX.w * 0.72)));
    const here = Math.min(room, kids.length - i);
    const whole = kids.length > 5 || ring > 0;
    const spread = whole ? Math.PI * 2 * (here / room) : Math.min(Math.PI * 0.9, here * 0.5);
    for (let j = 0; j < here; j++) {
      const a = outward + (here === 1 ? 0 : (j / (whole && here === room ? here : here - 1) - (whole && here === room ? 0 : 0.5)) * spread);
      out.set(kids[i + j], { x: parent.x + Math.cos(a) * r * 1.2, y: parent.y + Math.sin(a) * r * 0.82 });
    }
    i += here;
    ring++;
  }
  return out;
}

function layout(visible, links, originOf, restore) {
  const pos = new Map();
  const first = !placed;
  const existing = visible.filter((n) => nodes.get(n.id)?.home && !nodes.get(n.id).leaving);
  const middle = existing.length
    ? { x: existing.reduce((a, n) => a + nodes.get(n.id).home.x, 0) / existing.length, y: existing.reduce((a, n) => a + nodes.get(n.id).home.y, 0) / existing.length }
    : { x: 0, y: 0 };
  const groups = new Map();
  for (const n of visible) {
    const held = nodes.get(n.id);
    if (pins[n.id]) pos.set(n.id, { ...pins[n.id], m: 0 });
    else if (restore?.has(n.id)) pos.set(n.id, { ...restore.get(n.id), m: 0 });
    else if (held?.home && !held.leaving) pos.set(n.id, { ...held.home, m: 0.1 });
    else if (memory.has(n.id)) pos.set(n.id, { ...memory.get(n.id), m: 0.4 });
    else if (originOf.get(n.id)) groups.set(originOf.get(n.id), [...(groups.get(originOf.get(n.id)) || []), n.id]);
    else {
      const a = hash(n.id) % 360;
      const r = 60 + (hash(`${n.id}r`) % 520);
      pos.set(n.id, { x: Math.cos(a) * r, y: Math.sin(a) * r, m: 1 });
    }
  }
  for (const [origin, kids] of groups) {
    const at = pos.get(origin) || nodes.get(origin)?.home || middle;
    for (const [id, p] of fan(at, kids, middle)) pos.set(id, { ...p, m: 0.55 });
  }
  const list = [...pos.values()];
  // Only newcomers make room. If nothing came in, everything stays where it is.
  const incoming = visible.some((n) => !nodes.get(n.id)?.home || nodes.get(n.id).leaving);
  const ticks = first ? 280 : incoming ? 70 : 0;
  const all = [...links.values()];
  for (let t = 0; t < ticks; t++) {
    const heat = 1 - t / ticks;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = Math.max(dx * dx + dy * dy, 30);
        const f = (62000 / d2) * heat;
        const d = Math.sqrt(d2);
        a.x += (dx / d) * f * a.m;
        a.y += (dy / d) * f * 0.62 * a.m;
        b.x -= (dx / d) * f * b.m;
        b.y -= (dy / d) * f * 0.62 * b.m;
      }
      a.x -= a.x * 0.012 * heat * a.m;
      a.y -= a.y * 0.012 * heat * a.m;
    }
    for (const e of all) {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      const f = 0.012 * heat;
      a.x += (b.x - a.x) * f * a.m;
      a.y += (b.y - a.y) * f * a.m;
      b.x -= (b.x - a.x) * f * b.m;
      b.y -= (b.y - a.y) * f * b.m;
    }
  }
  // No two boxes on top of each other. What moved least so far gives way least.
  for (let round = 0; round < 80; round++) {
    let moved = false;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        const over = { x: BOX.w + 18 - Math.abs(a.x - b.x), y: BOX.h + 16 - Math.abs(a.y - b.y) };
        if (over.x <= 0 || over.y <= 0) continue;
        moved = true;
        const axis = over.y < over.x ? 'y' : 'x';
        const way = (a[axis] - b[axis] || (hash(`${i}`) % 2 ? 1 : -1)) > 0 ? 1 : -1;
        const share = a.m + b.m;
        if (!share) continue;
        a[axis] += way * over[axis] * (a.m / share);
        b[axis] -= way * over[axis] * (b.m / share);
      }
    }
    if (!moved) break;
  }
  return pos;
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

function paint(entry, n, kids) {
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
  const room = (hub ? 15 : 21) + (parts.thumb ? 0 : 4);
  parts.title.setAttribute('x', left);
  parts.sub.setAttribute('x', left);
  parts.title.textContent = clip(n.title, room);
  const kind = state.data.kinds.find((k) => k.id === n.kind)?.title || n.kind;
  parts.sub.textContent = hub ? `${kind} · ${kids.length} inside` : kind;
  parts.tip.textContent = n.title;
  parts.stripe.setAttribute('fill', kindColor(n.kind));
  parts.toggle.style.display = hub ? '' : 'none';
  parts.chevron.setAttribute('transform', `translate(${BOX.w / 2 - 17} 0) rotate(${collapsed.has(n.id) ? 0 : 90})`);
  entry.g.classList.toggle('hub', hub);
  entry.g.classList.toggle('flagged', n.flagsOpen > 0);
  entry.g.classList.toggle('draft', n.status === 'draft');
  entry.g.setAttribute('aria-label', `${n.title}, ${kind}${hub ? `, ${kids.length} inside, ${collapsed.has(n.id) ? 'folded' : 'unfolded'}` : ''}${n.flagsOpen ? ', has a desync warning' : ''}`);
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

  let press = null;
  toggle.addEventListener('pointerdown', (e) => e.stopPropagation());
  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    flip(n.id);
  });
  g.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    press = { sx: e.clientX, sy: e.clientY, ox: entry.at.x, oy: entry.at.y, moved: false };
    g.setPointerCapture(e.pointerId);
  });
  g.addEventListener('pointermove', (e) => {
    if (!press) return;
    const dx = (e.clientX - press.sx) / view.k;
    const dy = (e.clientY - press.sy) / view.k;
    if (Math.abs(dx) + Math.abs(dy) > 4) press.moved = true;
    if (!press.moved) return;
    entry.at.x = press.ox + dx;
    entry.at.y = press.oy + dy;
    entry.home = { x: entry.at.x, y: entry.at.y };
    g.classList.add('dragging');
    place(entry);
    drawEdges();
  });
  g.addEventListener('pointerup', () => {
    if (!press) return;
    const { moved } = press;
    press = null;
    g.classList.remove('dragging');
    if (moved) {
      const at = { x: Math.round(entry.at.x), y: Math.round(entry.at.y) };
      pins[n.id] = at;
      memory.set(n.id, at);
      post('/api/op/saveLayout', { positions: { [n.id]: at } });
    } else location.hash = nodeLink(n.id);
  });
  g.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') location.hash = nodeLink(n.id);
    if ((e.key === ' ' || e.key === 'ArrowRight' || e.key === 'ArrowLeft') && entry.g.classList.contains('hub')) {
      e.preventDefault();
      flip(n.id);
    }
  });
  return entry;
}

function makeEdge(link) {
  const path = s('path', { class: 'g-line' });
  const label = s('text', { class: 'g-link-label' });
  label.textContent = state.data.linkTypes[link.type]?.title || link.type;
  const g = s('g', { class: `g-edge ${link.type}` }, path, label);
  return { ...link, g, path, label, o: 0 };
}

function place(entry) {
  const { x, y, o, s: scale } = entry.at;
  entry.g.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`);
  entry.g.style.opacity = o;
}

function drawEdges() {
  for (const e of edges.values()) {
    const a = nodes.get(e.from)?.at;
    const b = nodes.get(e.to)?.at;
    if (!a || !b) continue;
    // A slight curve, so that lines meeting at one node can be told apart.
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const bend = 0.07;
    const cx = mx - dy * bend;
    const cy = my + dx * bend;
    e.path.setAttribute('d', `M${a.x} ${a.y} Q${cx} ${cy} ${b.x} ${b.y}`);
    e.g.style.opacity = e.o;
    e.label.setAttribute('x', (a.x + 2 * cx + b.x) / 4);
    e.label.setAttribute('y', (a.y + 2 * cy + b.y) / 4 - 4);
  }
}

const applyCamera = () => {
  camera.setAttribute('transform', `translate(${view.x} ${view.y}) scale(${view.k})`);
  svg.style.setProperty('--grid', `${24 * view.k}px`);
  svg.style.backgroundPosition = `${view.x}px ${view.y}px`;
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
    if (cameraAnim) cancelAnimationFrame(cameraAnim);
    cameraAnim = null;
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

function highlight() {
  const near = new Set();
  for (const e of edges.values()) {
    const on = !e.leaving && (e.from === selected || e.to === selected);
    e.g.classList.toggle('on', on);
    if (on) {
      near.add(e.from);
      near.add(e.to);
    }
  }
  svg.classList.toggle('has-selection', !!selected && nodes.has(selected) && !nodes.get(selected).leaving);
  for (const [id, entry] of nodes) {
    entry.g.classList.toggle('selected', id === selected);
    entry.g.classList.toggle('near', near.has(id));
    entry.g.setAttribute('aria-current', id === selected ? 'true' : 'false');
  }
}

function sync({ focus, restore } = {}) {
  if (!pane) return;
  const { visible, shown, links, byId, children } = wanted();
  const first = !placed;

  // Where each newcomer comes out of, and where each leaver goes into.
  const originOf = new Map();
  for (const n of visible) {
    if (nodes.has(n.id) && !nodes.get(n.id).leaving) continue;
    originOf.set(n.id, ancestors(n.id, byId).find((a) => nodes.has(a) && !nodes.get(a).leaving && shown.has(a)) || null);
  }

  const targets = layout(visible, links, originOf, restore);
  const moves = [];
  const opening = [];
  let order = 0;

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
    memory.set(n.id, entry.home);
    paint(entry, n, children.get(n.id) || []);
    if (origin && (fresh || originOf.has(n.id))) opening.push(to);
    const a = { ...entry.at };
    const delay = fresh && origin ? Math.min(order++ * 12, 180) : 0;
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
    const into = standIn(id, byId);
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

  countEl.textContent = `${visible.length} of ${state.data.nodes.length} shown`;
  drawChrome();
}

function remember() {
  saved.write('collapsed', [...collapsed]);
  saved.write('hiddenKinds', [...hiddenKinds]);
}

// Unfolding pushes neighbours aside, so folding again puts them back exactly where they were.
const beforeOpening = new Map();
function flip(id) {
  let restore;
  if (collapsed.has(id)) {
    beforeOpening.set(id, new Map([...nodes].filter(([, e]) => !e.leaving).map(([k, e]) => [k, { ...e.home }])));
    collapsed.delete(id);
  } else {
    restore = beforeOpening.get(id);
    beforeOpening.delete(id);
    collapsed.add(id);
  }
  remember();
  sync({ restore });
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
}

export const graph = {
  get ready() { return !!pane; },

  mount(el, { onHide }) {
    pane = el;
    edgeLayer = s('g');
    nodeLayer = s('g');
    camera = s('g', {}, edgeLayer, nodeLayer);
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
    pane.append(svg, h('div', { class: 'graph-top' },
      h('div', { class: 'graph-float' }, legendEl),
      h('div', { class: 'graph-float row' }, search, searchList,
        tool('unfold-vertical', 'Unfold everything', () => { collapsed = new Set(); remember(); sync(); }),
        tool('fold-vertical', 'Fold everything', () => { collapsed = new Set(family().children.keys()); remember(); sync(); }),
        h('button', { class: 'icon-button graph-hide', title: 'Hide the graph', 'aria-label': 'Hide the graph', onclick: onHide }, icon('panel-left')))),
    h('div', { class: 'graph-zoom graph-float' },
      tool('zoom-in', 'Zoom in', () => zoomBy(1.3)), tool('zoom-out', 'Zoom out', () => zoomBy(1 / 1.3)), tool('maximize', 'Fit everything', () => graph.fit())),
    h('div', { class: 'graph-foot' }, countEl));

    let pan = null;
    svg.addEventListener('pointerdown', (e) => {
      if (cameraAnim) cancelAnimationFrame(cameraAnim);
      cameraAnim = null;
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
      zoomAt(e.clientX - box.left, e.clientY - box.top, Math.exp(-e.deltaY * 0.0012));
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
    if (!placed) {
      fetch('/api/layout').then((r) => r.json()).then((held) => {
        pins = held;
        if (placed) return;
        sync();
        // A node was asked for before the graph could show it.
        const wanted_ = selected;
        selected = null;
        if (wanted_) {
          this.select(wanted_);
          this.frameSelection();
        }
      });
      return;
    }
    sync();
  },

  select(id) {
    if (selected === id) return;
    selected = id;
    if (!pane || !placed) return;
    if (!id) return highlight();
    const { byId } = family();
    // Opening something inside a folded group unfolds its way there.
    const shut = ancestors(id, byId).filter((a) => collapsed.has(a));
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
  if (cameraAnim) cancelAnimationFrame(cameraAnim);
  cameraAnim = null;
  const k = Math.min(2.5, Math.max(0.15, view.k * by));
  view.x = mx - ((mx - view.x) * k) / view.k;
  view.y = my - ((my - view.y) * k) / view.k;
  view.k = k;
  applyCamera();
}

function zoomBy(by) {
  const box = svg.getBoundingClientRect();
  const k = Math.min(2.5, Math.max(0.15, view.k * by));
  const mx = box.width / 2;
  const my = box.height / 2;
  animate([], { k, x: mx - ((mx - view.x) * k) / view.k, y: my - ((my - view.y) * k) / view.k });
}

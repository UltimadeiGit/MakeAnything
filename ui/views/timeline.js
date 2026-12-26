// The plan, from design/timeline.yaml: a track of phases against the calendar, and a board with a
// column for each phase. It patches itself in place when the file changes, so what moved can be seen
// moving, whoever moved it.
import { h, state, op, icon, nodeLink } from '../lib.js';

const NEXT = { todo: 'doing', doing: 'done', done: 'todo' };
const SAY = { todo: 'To do', doing: 'In progress', done: 'Done' };
const DAY = 86400000;
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let page = null;
let drawn = '';
let drag = null;
let refocus = null;

const change = (action, args) => op('timeline', { action, ...args });
const day = (date) => Date.parse(`${date}T00:00:00Z`) / DAY;
const todayText = () => new Date().toISOString().slice(0, 10);
const dateLabel = (date, year) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: year ? 'numeric' : undefined, timeZone: 'UTC' });
const nodeTitle = (id) => state.data.nodes.find((n) => n.id === id)?.title;

function away(date) {
  const n = Math.round(day(date) - day(todayText()));
  if (n === 0) return 'today';
  const size = Math.abs(n) >= 63 ? `${Math.round(Math.abs(n) / 7)} weeks` : `${Math.abs(n)} day${Math.abs(n) === 1 ? '' : 's'}`;
  return n > 0 ? `in ${size}` : `${size} ago`;
}

// Where each phase sits on the track, from 0 to 1. Only a plan where every phase has a date is drawn
// to scale; otherwise phases share the track evenly and there is no "today".
function track(t) {
  const phases = t.phases;
  if (!phases.length) return { scaled: false, items: [] };
  if (!phases.every((p) => p.ends)) return { scaled: false, items: phases.map((p, i) => ({ phase: p, from: i / phases.length, to: (i + 1) / phases.length })) };
  const ends = phases.map((p) => day(p.ends));
  const start = t.start ? day(t.start) : Math.min(ends[0] - 31, day(todayText()));
  const end = Math.max(...ends, start + 1);
  const at = (d) => (d - start) / (end - start);
  let prev = start;
  const items = phases.map((p, i) => {
    const from = p.milestone ? ends[i] : prev;
    prev = Math.max(prev, ends[i]);
    return { phase: p, from: at(from), to: at(ends[i]) };
  });
  const months = [];
  const first = new Date(start * DAY);
  for (let m = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1)); m.getTime() / DAY < end; m.setUTCMonth(m.getUTCMonth() + 1)) {
    months.push({ at: at(m.getTime() / DAY), label: m.toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' }), year: m.getUTCMonth() === 0 ? m.getUTCFullYear() : null });
  }
  const now = at(day(todayText()));
  return { scaled: true, items, months, today: now >= 0 && now <= 1 ? now : null };
}

// --- pieces ----------------------------------------------------------------------------------------

const SVG = {
  todo: '<circle cx="10" cy="10" r="7.2" class="ring"/>',
  doing: '<circle cx="10" cy="10" r="7.2" class="ring"/><path d="M10 2.8 A7.2 7.2 0 0 1 10 17.2 Z" class="half"/>',
  done: '<circle cx="10" cy="10" r="8" class="disc"/><path d="M6.3 10.3 l2.5 2.5 l5-5.2" class="tick"/>',
};

function statusButton(goal) {
  const status = goal.status || 'todo';
  const b = h('button', { class: `tl-status ${status}`, title: `${SAY[status]}. Click to mark ${SAY[NEXT[status]].toLowerCase()}`, 'aria-label': `${goal.title}: ${SAY[status]}. Mark ${SAY[NEXT[status]].toLowerCase()}`,
    onclick: (e) => { e.stopPropagation(); setStatus(goal, NEXT[status]); } });
  b.innerHTML = `<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">${SVG[status]}</svg>`;
  return b;
}

function setStatus(goal, status) {
  refocus = `[data-goal="${goal.id}"] .tl-status`;
  return change('updateGoal', { id: goal.id, status });
}

// An input that takes the place of some text until Enter or Escape.
function editInPlace(holder, { value, type = 'text', placeholder, save }) {
  const input = h('input', { class: 'tl-edit', type, value: value || '', placeholder, 'data-dirty': '' });
  let finished = false;
  const finish = async (keep) => {
    if (finished) return;
    finished = true;
    input.removeAttribute('data-dirty');
    const v = input.value.trim();
    if (keep && v !== (value || '')) await save(v);
    else draw(true);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));
  holder.replaceChildren(input);
  input.focus();
  if (type === 'text') input.select();
}

function aboutPicker(goal, holder) {
  const list = h('datalist', { id: `tl-nodes-${goal.id}` }, state.data.nodes.map((n) => h('option', { value: n.title })));
  const input = h('input', { class: 'tl-edit small', placeholder: 'Link a node…', list: list.id, 'data-dirty': '' });
  const done = (keep) => {
    input.removeAttribute('data-dirty');
    const hit = keep && state.data.nodes.find((n) => n.title.toLowerCase() === input.value.trim().toLowerCase());
    if (hit && !(goal.about || []).includes(hit.id)) change('updateGoal', { id: goal.id, about: [...(goal.about || []), hit.id] });
    else draw(true);
  };
  input.addEventListener('change', () => done(true));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') done(false);
    e.stopPropagation();
  });
  holder.replaceChildren(input, list);
  input.focus();
}

function goalCard(goal, phase, phases) {
  const status = goal.status || 'todo';
  const title = h('div', { class: 'tl-goal-title', ondblclick: () => rename() }, goal.title);
  const about = h('div', { class: 'tl-about' }, (goal.about || []).map((id) => h('span', { class: 'chip tl-chip' },
    h('a', { href: nodeLink(id), onclick: (e) => e.stopPropagation() }, nodeTitle(id) || id),
    h('button', { class: 'chip-x', title: 'Unlink', 'aria-label': `Unlink ${nodeTitle(id) || id}`, onclick: () => change('updateGoal', { id: goal.id, about: goal.about.filter((x) => x !== id) }) }, '×'))));
  const rename = () => editInPlace(title, { value: goal.title, save: (v) => change('updateGoal', { id: goal.id, title: v }) });
  const at = phases.indexOf(phase);
  const index = phase.goals.indexOf(goal);
  const move = (to, i) => change('moveGoal', { id: goal.id, phase: phases[to].id, index: i });
  const card = h('div', { class: `tl-goal ${status}`, 'data-goal': goal.id, draggable: 'true', tabindex: 0, 'aria-label': `${goal.title}, ${SAY[status]}` },
    statusButton(goal),
    h('div', { class: 'tl-goal-body' }, title, goal.note ? h('div', { class: 'tl-note' }, goal.note) : null, about),
    h('div', { class: 'tl-tools' },
      h('button', { class: 'icon-button', title: 'Rename', 'aria-label': 'Rename', onclick: rename }, icon('pencil', 13)),
      h('button', { class: 'icon-button', title: 'Link a node', 'aria-label': 'Link a node', onclick: () => aboutPicker(goal, about) }, icon('link', 13)),
      h('button', { class: 'icon-button', title: 'Remove', 'aria-label': 'Remove', onclick: () => change('removeGoal', { id: goal.id }) }, icon('trash-2', 13))));
  card.addEventListener('keydown', (e) => {
    if (e.target !== card) return;
    const alt = e.altKey;
    if (e.key === ' ') { e.preventDefault(); setStatus(goal, NEXT[status]); }
    else if (e.key === 'Enter') rename();
    else if (alt && e.key === 'ArrowUp' && index > 0) { e.preventDefault(); refocus = `[data-goal="${goal.id}"]`; move(at, index - 1); }
    else if (alt && e.key === 'ArrowDown' && index < phase.goals.length - 1) { e.preventDefault(); refocus = `[data-goal="${goal.id}"]`; move(at, index + 1); }
    else if (alt && e.key === 'ArrowLeft' && at > 0) { e.preventDefault(); refocus = `[data-goal="${goal.id}"]`; move(at - 1, phases[at - 1].goals.length); }
    else if (alt && e.key === 'ArrowRight' && at < phases.length - 1) { e.preventDefault(); refocus = `[data-goal="${goal.id}"]`; move(at + 1, phases[at + 1].goals.length); }
  });
  card.addEventListener('dragstart', (e) => {
    drag = { id: goal.id, card };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', goal.title);
    requestAnimationFrame(() => card.classList.add('dragging'));
  });
  card.addEventListener('dragend', () => {
    card.classList.remove('dragging');
    page?.querySelectorAll('.tl-drop').forEach((d) => d.remove());
    drag = null;
  });
  return card;
}

// Where in a list a dragged card would land, from the pointer's height.
function dropIndex(list, y) {
  const cards = [...list.querySelectorAll('.tl-goal:not(.dragging)')];
  const i = cards.findIndex((c) => {
    const r = c.getBoundingClientRect();
    return y < r.top + r.height / 2;
  });
  return { cards, index: i < 0 ? cards.length : i };
}

function dropZone(list, phase) {
  list.addEventListener('dragover', (e) => {
    if (!drag) return;
    e.preventDefault();
    const { cards, index } = dropIndex(list, e.clientY);
    const marker = page.querySelector('.tl-drop') || h('div', { class: 'tl-drop' });
    const before = cards[index];
    if (before) { if (marker.nextSibling !== before) list.insertBefore(marker, before); }
    else if (marker.parentNode !== list || marker.nextSibling) list.append(marker);
  });
  list.addEventListener('drop', (e) => {
    if (!drag) return;
    e.preventDefault();
    const { index } = dropIndex(list, e.clientY);
    const marker = page.querySelector('.tl-drop');
    // Show it where it was dropped at once. The reply from the file puts it there for good.
    const before = flipRecord();
    if (marker) marker.replaceWith(drag.card);
    flipPlay(before);
    change('moveGoal', { id: drag.id, phase: phase.id, index });
  });
}

function addGoalInput(phase) {
  const input = h('input', { class: 'tl-add', placeholder: 'Add a goal…', 'data-phase-add': phase.id, 'aria-label': `Add a goal to ${phase.title}` });
  input.addEventListener('input', () => (input.value ? input.setAttribute('data-dirty', '') : input.removeAttribute('data-dirty')));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { input.value = ''; input.removeAttribute('data-dirty'); input.blur(); }
    if (e.key !== 'Enter' || !input.value.trim()) return;
    const title = input.value.trim();
    input.value = '';
    input.removeAttribute('data-dirty');
    // Typing one after another shouldn't need a click between them.
    refocus = `[data-phase-add="${phase.id}"]`;
    change('addGoal', { phase: phase.id, title });
  });
  return input;
}

function phaseColumn(phase, phases, stats) {
  const at = phases.indexOf(phase);
  const s = stats.phases[phase.id] || { total: 0, done: 0, doing: 0 };
  const complete = s.total > 0 && s.done === s.total;
  const late = phase.ends && phase.ends < todayText() && !complete && s.total > 0;
  const title = h('h2', { class: 'tl-phase-title', ondblclick: () => rename() }, phase.milestone ? h('span', { class: 'tl-diamond', 'aria-hidden': 'true' }) : null, phase.title);
  const rename = () => editInPlace(title, { value: phase.title, save: (v) => change('updatePhase', { id: phase.id, title: v }) });
  const when = h('button', { class: `tl-when ${late ? 'late' : ''}`, title: 'Set the date it ends', onclick: () => editInPlace(when, { value: phase.ends, type: 'date', save: (v) => change('updatePhase', { id: phase.id, ends: v || null }) }) },
    phase.ends ? `${phase.milestone ? '' : 'ends '}${dateLabel(phase.ends, true)} · ${away(phase.ends)}` : 'No date');
  const list = h('div', { class: 'tl-list' }, phase.goals.map((g) => goalCard(g, phase, phases)));
  dropZone(list, phase);
  return h('section', { class: `tl-column ${phase.milestone ? 'milestone' : ''} ${complete ? 'complete' : ''} ${late ? 'late' : ''}`, 'data-phase': phase.id, 'aria-label': phase.title },
    h('header', { class: 'tl-phase-head' },
      h('div', { class: 'row spread' }, title,
        h('div', { class: 'tl-tools' },
          h('button', { class: 'icon-button', title: phase.milestone ? 'Make it a phase' : 'Make it a milestone', 'aria-label': 'Milestone', onclick: () => change('updatePhase', { id: phase.id, milestone: !phase.milestone }) }, h('span', { class: 'tl-diamond small' })),
          at > 0 ? h('button', { class: 'icon-button', title: 'Move earlier', 'aria-label': 'Move earlier', onclick: () => change('movePhase', { id: phase.id, index: at - 1 }) }, h('span', { class: 'flip-x' }, icon('chevron-right', 13))) : null,
          at < phases.length - 1 ? h('button', { class: 'icon-button', title: 'Move later', 'aria-label': 'Move later', onclick: () => change('movePhase', { id: phase.id, index: at + 1 }) }, icon('chevron-right', 13)) : null,
          h('button', { class: 'icon-button', title: s.total ? 'Move or remove its goals first' : 'Remove', 'aria-label': 'Remove', disabled: s.total > 0, onclick: () => change('removePhase', { id: phase.id }) }, icon('trash-2', 13)))),
      h('div', { class: 'row spread' }, when, h('span', { class: 'tl-count' }, `${s.done}/${s.total}`)),
      h('div', { class: 'tl-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': s.total, 'aria-valuenow': s.done },
        h('div', { class: 'tl-bar-doing', 'data-fill': `doing-${phase.id}`, style: { width: `${s.total ? ((s.done + s.doing) / s.total) * 100 : 0}%` } }),
        h('div', { class: 'tl-bar-done', 'data-fill': `done-${phase.id}`, style: { width: `${s.total ? (s.done / s.total) * 100 : 0}%` } })),
      phase.note ? h('p', { class: 'tl-note' }, phase.note) : null),
    list, addGoalInput(phase));
}

function newPhaseColumn(count) {
  const title = h('input', { class: 'tl-add', placeholder: 'Name a new phase…', 'aria-label': 'New phase name' });
  const ends = h('input', { class: 'tl-add', type: 'date', 'aria-label': 'When it ends', title: 'When it ends (optional)' });
  const milestone = h('input', { type: 'checkbox' });
  const dirty = () => (title.value ? title.setAttribute('data-dirty', '') : title.removeAttribute('data-dirty'));
  title.addEventListener('input', dirty);
  const add = () => {
    if (!title.value.trim()) return title.focus();
    const args = { title: title.value.trim(), ends: ends.value || undefined, milestone: milestone.checked, index: count };
    title.value = '';
    dirty();
    change('addPhase', args);
  };
  title.addEventListener('keydown', (e) => e.key === 'Enter' && add());
  return h('section', { class: 'tl-column tl-new' },
    h('h2', {}, 'New phase'), title, ends,
    h('label', { class: 'row small muted' }, milestone, 'A milestone: one date, such as a launch'),
    h('button', { onclick: add }, icon('plus', 14), 'Add'));
}

function trackView(t, stats) {
  const { scaled, items, months = [], today } = track(t);
  const bar = h('div', { class: 'tl-track', role: 'list', 'aria-label': 'Phases over time' },
    items.filter((it) => !it.phase.milestone).map((it) => {
      const s = stats.phases[it.phase.id];
      const pct = s.total ? (s.done / s.total) * 100 : 0;
      return h('a', { class: 'tl-seg', role: 'listitem', href: '#/timeline', 'data-seg': it.phase.id, title: `${it.phase.title}: ${s.done} of ${s.total} done`,
        style: { left: `${it.from * 100}%`, width: `${Math.max(0.5, (it.to - it.from) * 100)}%` },
        onclick: (e) => { e.preventDefault(); page.querySelector(`[data-phase="${it.phase.id}"]`)?.scrollIntoView({ behavior: calm() ? 'auto' : 'smooth', inline: 'center', block: 'nearest' }); } },
      h('span', { class: 'tl-seg-fill', 'data-fill': `seg-${it.phase.id}`, style: { width: `${pct}%` } }), h('span', { class: 'tl-seg-label' }, it.phase.title));
    }),
    items.filter((it) => it.phase.milestone).map((it) => h('span', { class: 'tl-mark', title: `${it.phase.title}${it.phase.ends ? `, ${dateLabel(it.phase.ends, true)}` : ''}`, style: { left: `${it.to * 100}%` } },
      h('span', { class: 'tl-diamond' }), h('span', { class: 'tl-mark-label' }, it.phase.title))),
    today !== null ? h('span', { class: 'tl-today', style: { left: `${today * 100}%` }, title: 'Today' }, h('span', {}, 'Today')) : null);
  const ticks = scaled ? h('div', { class: 'tl-months', 'aria-hidden': 'true' }, months.map((m) => h('span', { style: { left: `${m.at * 100}%` } }, m.year ? `${m.label} ${m.year}` : m.label))) : null;
  return h('div', { class: 'tl-track-wrap' }, bar, ticks);
}

function summary(t, stats) {
  const { done, doing, total } = stats.all;
  const pct = total ? Math.round((done / total) * 100) : 0;
  const next = t.phases.find((p) => p.milestone && p.ends && p.ends >= todayText());
  const r = 17;
  const ring = h('div', { class: 'tl-ring', role: 'img', 'aria-label': `${pct}% done` });
  ring.innerHTML = `<svg viewBox="0 0 44 44" width="44" height="44"><circle cx="22" cy="22" r="${r}" class="track"/><circle cx="22" cy="22" r="${r}" class="fill" data-ring stroke-dasharray="${2 * Math.PI * r}" stroke-dashoffset="${2 * Math.PI * r * (1 - pct / 100)}"/></svg><b>${pct}%</b>`;
  return h('div', { class: 'tl-summary' }, ring,
    h('div', {}, h('div', {}, h('b', {}, `${done} of ${total}`), ' goals done', doing ? h('span', { class: 'muted' }, ` · ${doing} in progress`) : null),
      next ? h('div', { class: 'muted small' }, h('span', { class: 'tl-diamond small' }), ` ${next.title} ${away(next.ends)}, ${dateLabel(next.ends, true)}`) : h('div', { class: 'faint small' }, 'Mark a phase as a milestone to count down to it')));
}

function body() {
  const t = state.data.timeline || { phases: [] };
  const stats = t.progress || { phases: {}, all: { done: 0, doing: 0, total: 0 } };
  const phases = t.phases;
  return [
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Timeline'), h('p', {}, 'The plan, in ', h('code', {}, 'design/timeline.yaml'), '. Drag goals to change their priority or phase. Click a circle to move a goal along')),
      phases.length ? summary(t, stats) : null),
    t.broken ? h('div', { class: 'empty' }, 'design/timeline.yaml can\'t be read. The Check page says why.') : null,
    phases.length ? trackView(t, stats) : h('div', { class: 'empty tl-empty' }, h('b', {}, 'No plan yet.'), ' Add a phase to start one, such as a month or a milestone. Agents can write ', h('code', {}, 'design/timeline.yaml'), ' too.'),
    h('div', { class: 'tl-board' }, phases.map((p) => phaseColumn(p, phases, stats)), newPhaseColumn(phases.length)),
  ].filter(Boolean);
}

// --- moving things smoothly ------------------------------------------------------------------------

function flipRecord() {
  const at = new Map();
  page?.querySelectorAll('[data-goal], [data-phase]').forEach((el) => at.set(el.dataset.goal ? `g:${el.dataset.goal}` : `p:${el.dataset.phase}`, el.getBoundingClientRect()));
  return at;
}

function flipPlay(before, statuses = new Map()) {
  if (calm() || !page) return;
  page.querySelectorAll('[data-goal], [data-phase]').forEach((el) => {
    const key = el.dataset.goal ? `g:${el.dataset.goal}` : `p:${el.dataset.phase}`;
    const was = before.get(key);
    const now = el.getBoundingClientRect();
    if (!was) {
      if (before.size) el.animate([{ opacity: 0, transform: 'translateY(-6px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.22,1,.36,1)' });
      return;
    }
    const dx = was.left - now.left;
    const dy = was.top - now.top;
    if (Math.abs(dx) + Math.abs(dy) > 1) el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 340, easing: 'cubic-bezier(.22,1,.36,1)' });
  });
  // A goal that has just been finished gets a moment of its own.
  for (const [id, status] of statuses) {
    const el = page.querySelector(`[data-goal="${id}"]`);
    if (el && status !== 'done' && el.classList.contains('done')) burst(el.querySelector('.tl-status'));
  }
}

function burst(at) {
  if (!at || calm()) return;
  at.classList.add('pop');
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const spark = h('span', { class: 'tl-spark', style: { '--dx': `${Math.cos(a) * 20}px`, '--dy': `${Math.sin(a) * 20}px`, animationDelay: `${i * 8}ms` } });
    at.append(spark);
    setTimeout(() => spark.remove(), 700);
  }
}

// Bars and the ring start where they were, then slide to where they are now.
function carryFills(old) {
  const next = [...page.querySelectorAll('[data-fill]')];
  for (const el of next) {
    const was = old.fills.get(el.dataset.fill);
    if (was === undefined || calm()) continue;
    const target = el.style.width;
    el.style.transition = 'none';
    el.style.width = was;
    requestAnimationFrame(() => requestAnimationFrame(() => { el.style.transition = ''; el.style.width = target; }));
  }
  const ring = page.querySelector('[data-ring]');
  if (ring && old.ring !== null && !calm()) {
    const target = ring.getAttribute('stroke-dashoffset');
    ring.style.transition = 'none';
    ring.setAttribute('stroke-dashoffset', old.ring);
    requestAnimationFrame(() => requestAnimationFrame(() => { ring.style.transition = ''; ring.setAttribute('stroke-dashoffset', target); }));
  }
}

// Where the keyboard is, as something that can be found again after the board is rebuilt.
function focusKey() {
  const el = document.activeElement;
  if (!page || !el || !page.contains(el)) return null;
  if (el.dataset.goal) return `[data-goal="${el.dataset.goal}"]`;
  if (el.dataset.phaseAdd) return `[data-phase-add="${el.dataset.phaseAdd}"]`;
  const card = el.closest('[data-goal]');
  if (card && el.classList.contains('tl-status')) return `[data-goal="${card.dataset.goal}"] .tl-status`;
  return null;
}

function draw(force = false) {
  const sig = JSON.stringify(state.data.timeline);
  if (!page || (!force && sig === drawn)) return;
  const held = focusKey();
  const before = flipRecord();
  const statuses = new Map();
  page.querySelectorAll('[data-goal]').forEach((el) => statuses.set(el.dataset.goal, ['todo', 'doing', 'done'].find((s) => el.classList.contains(s))));
  const old = { fills: new Map([...page.querySelectorAll('[data-fill]')].map((el) => [el.dataset.fill, el.style.width])), ring: page.querySelector('[data-ring]')?.getAttribute('stroke-dashoffset') ?? null };
  const board = page.querySelector('.tl-board');
  const scroll = board ? board.scrollLeft : 0;
  page.replaceChildren(...body());
  const nextBoard = page.querySelector('.tl-board');
  if (nextBoard) nextBoard.scrollLeft = scroll;
  drawn = sig;
  carryFills(old);
  flipPlay(before, statuses);
  // What was asked for wins, once it's on the page. Otherwise the keyboard stays where it was.
  const target = (refocus && page.querySelector(refocus)) || (held && page.querySelector(held));
  if (refocus && page.querySelector(refocus)) refocus = null;
  target?.focus({ preventScroll: true });
}

export default {
  render() {
    page = h('div', { class: 'page wide tl-page' });
    drawn = '';
    draw(true);
    return page;
  },
  // Someone typing keeps their text. Otherwise whatever changed moves into place.
  refresh(holder) {
    if (!page || !holder.contains(page)) return false;
    if (!holder.querySelector('[data-dirty]')) draw();
    return true;
  },
};

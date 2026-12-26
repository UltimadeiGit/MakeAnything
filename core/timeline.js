// The plan: phases in order, each with goals in order of priority, in design/timeline.yaml. People
// edit it in the Timeline tab, agents by hand or through these functions. Every change reads the file
// again first, so an edit never throws away one that landed in the meantime.
import { fromYaml, newId, slug, toYaml } from './format.js';

export const TIMELINE = 'design/timeline.yaml';
export const STATUSES = ['todo', 'doing', 'done'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const HEADER = '# The plan: phases in order, and the goals in each in order of priority.\n# Edited in the Timeline tab, or by hand. `mk check` checks it.\n';

export const today = () => new Date().toISOString().slice(0, 10);

// The file as it is, or an empty plan. Shapes that can't be used are left for `timelineProblems`.
export function readTimeline(store) {
  if (!store.exists(TIMELINE)) return { phases: [] };
  const raw = fromYaml(store.read(TIMELINE)) || {};
  return { ...raw, phases: Array.isArray(raw.phases) ? raw.phases.map((ph) => ({ ...ph, goals: Array.isArray(ph?.goals) ? ph.goals : [] })) : [] };
}

export function writeTimeline(store, timeline) {
  const phases = timeline.phases.map(({ goals, ...phase }) => ({ ...phase, goals: goals.map(tidyGoal) }));
  store.write(TIMELINE, HEADER + toYaml({ ...timeline, phases }));
}

// Empty fields are left out, so the file stays short enough to read.
function tidyGoal(goal) {
  const out = {};
  for (const [k, v] of Object.entries(goal)) if (v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)) out[k] = v;
  return out;
}

// What `mk check` reports. Errors make the file unusable; warnings are about what it points to.
export function timelineProblems(store, nodeExists) {
  const out = [];
  if (!store.exists(TIMELINE)) return out;
  let raw;
  try {
    raw = fromYaml(store.read(TIMELINE)) || {};
  } catch (e) {
    return [{ severity: 'error', message: e.message }];
  }
  if (!Array.isArray(raw.phases)) return [{ severity: 'error', message: 'needs a list called phases' }];
  const error = (message) => out.push({ severity: 'error', message });
  const warn = (message) => out.push({ severity: 'warning', message });
  const ids = new Set();
  const unique = (id, what) => {
    if (!id) return error(`a ${what} has no id`);
    if (ids.has(id)) error(`the id ${id} is used twice`);
    ids.add(id);
  };
  if (raw.start !== undefined && !DATE.test(String(raw.start))) error(`start should be a date like 2027-01-31, not ${raw.start}`);
  let lastEnd = raw.start && DATE.test(String(raw.start)) ? String(raw.start) : null;
  for (const phase of raw.phases) {
    if (!phase || typeof phase !== 'object') { error('each phase needs an id and a title'); continue; }
    unique(phase.id, 'phase');
    if (!phase.title) error(`phase ${phase.id} has no title`);
    if (phase.ends !== undefined) {
      if (!DATE.test(String(phase.ends))) error(`phase ${phase.id} ends on ${phase.ends}, which isn't a date like 2027-01-31`);
      else {
        if (lastEnd && String(phase.ends) < lastEnd) warn(`phase ${phase.id} ends before the one above it`);
        lastEnd = String(phase.ends);
      }
    }
    if (phase.goals !== undefined && !Array.isArray(phase.goals)) { error(`the goals of ${phase.id} should be a list`); continue; }
    for (const goal of phase.goals || []) {
      if (!goal || typeof goal !== 'object') { error(`a goal in ${phase.id} needs an id and a title`); continue; }
      unique(goal.id, 'goal');
      if (!goal.title) error(`goal ${goal.id} has no title`);
      if (goal.status !== undefined && !STATUSES.includes(goal.status)) error(`goal ${goal.id} is ${goal.status}, which should be one of ${STATUSES.join(', ')}`);
      for (const id of [].concat(goal.about || [])) if (!nodeExists(id)) warn(`goal ${goal.id} is about ${id}, which doesn't exist`);
    }
  }
  return out;
}

// How far along each phase is, and the whole plan. A goal with no status is still to do.
export function progress(timeline) {
  const count = (goals) => ({ total: goals.length, done: goals.filter((g) => g.status === 'done').length, doing: goals.filter((g) => g.status === 'doing').length });
  return { phases: Object.fromEntries(timeline.phases.map((ph) => [ph.id, count(ph.goals)])), all: count(timeline.phases.flatMap((ph) => ph.goals)) };
}

class TimelineError extends Error {}

function find(timeline, id) {
  for (const phase of timeline.phases) {
    const at = phase.goals.findIndex((g) => g.id === id);
    if (at >= 0) return { phase, at, goal: phase.goals[at] };
  }
  throw new TimelineError(`there is no goal called ${id}`);
}

function phaseOf(timeline, id) {
  const phase = timeline.phases.find((ph) => ph.id === id);
  if (!phase) throw new TimelineError(`there is no phase called ${id}`);
  return phase;
}

const clampIndex = (i, length) => Math.max(0, Math.min(Number.isInteger(i) ? i : length, length));
const takenIn = (timeline) => (id) => timeline.phases.some((ph) => ph.id === id || ph.goals.some((g) => g.id === id));
const checkDate = (value) => {
  if (value && !DATE.test(value)) throw new TimelineError(`${value} isn't a date like 2027-01-31`);
  return value || undefined;
};
const checkTitle = (title) => {
  const text = String(title ?? '').trim();
  if (!text) throw new TimelineError('it needs a title');
  return text;
};

// Each change the Timeline tab can make. They throw TimelineError for anything a person should be told.
export const changes = {
  addPhase(t, { title, ends, milestone, index }) {
    const base = slug(title) || 'phase';
    const id = takenIn(t)(base) ? newId(base, takenIn(t)) : base;
    const phase = { id, title: checkTitle(title), ends: checkDate(ends), milestone: milestone || undefined, goals: [] };
    t.phases.splice(clampIndex(index, t.phases.length), 0, phase);
    return { id };
  },
  updatePhase(t, { id, title, ends, note, milestone }) {
    const phase = phaseOf(t, id);
    if (title !== undefined) phase.title = checkTitle(title);
    if (ends !== undefined) phase.ends = checkDate(ends);
    if (note !== undefined) phase.note = String(note).trim() || undefined;
    if (milestone !== undefined) phase.milestone = milestone || undefined;
    return { id };
  },
  movePhase(t, { id, index }) {
    const phase = phaseOf(t, id);
    t.phases.splice(t.phases.indexOf(phase), 1);
    t.phases.splice(clampIndex(index, t.phases.length), 0, phase);
    return { id };
  },
  // A phase with goals in it can't go, so nothing is lost by accident.
  removePhase(t, { id }) {
    const phase = phaseOf(t, id);
    if (phase.goals.length) throw new TimelineError(`${phase.title} still has goals. Move or remove them first`);
    t.phases.splice(t.phases.indexOf(phase), 1);
    return { id };
  },
  addGoal(t, { phase, title, about, index }) {
    const into = phaseOf(t, phase);
    const id = newId('g', takenIn(t));
    into.goals.splice(clampIndex(index, into.goals.length), 0, { id, title: checkTitle(title), status: 'todo', about: [].concat(about || []) });
    return { id };
  },
  updateGoal(t, { id, title, status, about, note }) {
    const { goal } = find(t, id);
    if (title !== undefined) goal.title = checkTitle(title);
    if (note !== undefined) goal.note = String(note).trim() || undefined;
    if (about !== undefined) goal.about = [].concat(about || []);
    if (status !== undefined) {
      if (!STATUSES.includes(status)) throw new TimelineError(`${status} should be one of ${STATUSES.join(', ')}`);
      // When it was done is worth keeping. Taking it back to do forgets it.
      if (status === 'done' && goal.status !== 'done') goal.done = today();
      if (status !== 'done') delete goal.done;
      goal.status = status;
    }
    return { id };
  },
  // Moving within a phase changes its priority. Moving to another phase puts it where it's dropped.
  moveGoal(t, { id, phase, index }) {
    const from = find(t, id);
    const into = phaseOf(t, phase ?? from.phase.id);
    from.phase.goals.splice(from.at, 1);
    into.goals.splice(clampIndex(index, into.goals.length), 0, from.goal);
    return { id };
  },
  removeGoal(t, { id }) {
    const { phase, at } = find(t, id);
    phase.goals.splice(at, 1);
    return { id };
  },
};

export function changeTimeline(store, action, args) {
  if (!Object.hasOwn(changes, action)) throw new TimelineError(`there is no timeline change called ${action}`);
  const timeline = readTimeline(store);
  const out = changes[action](timeline, args || {});
  writeTimeline(store, timeline);
  return out;
}

export { TimelineError };

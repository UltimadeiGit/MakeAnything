import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGame, errorsOf } from './helpers.js';
import { check } from '../core/check.js';
import { ops, OpError } from '../core/ops.js';
import { changeTimeline, readTimeline, progress, TIMELINE } from '../core/timeline.js';
import { createServer } from '../server/index.js';

const plan = (g) => {
  const jan = changeTimeline(g.p.store, 'addPhase', { title: 'January', ends: '2027-01-31' }).id;
  const feb = changeTimeline(g.p.store, 'addPhase', { title: 'February', ends: '2027-02-28' }).id;
  const a = changeTimeline(g.p.store, 'addGoal', { phase: jan, title: 'Make the sword', about: ['sword'] }).id;
  const b = changeTimeline(g.p.store, 'addGoal', { phase: jan, title: 'Draw the sword' }).id;
  return { jan, feb, a, b };
};

test('timeline: phases and goals keep their order, and moving one changes it', () => {
  const g = makeGame({ git: false });
  const { jan, feb, a, b } = plan(g);
  assert.equal(jan, 'january');
  changeTimeline(g.p.store, 'moveGoal', { id: b, phase: jan, index: 0 });
  assert.deepEqual(readTimeline(g.p.store).phases[0].goals.map((x) => x.id), [b, a]);
  changeTimeline(g.p.store, 'moveGoal', { id: a, phase: feb, index: 5 });
  const t = readTimeline(g.p.store);
  assert.deepEqual(t.phases.map((p) => p.goals.map((x) => x.id)), [[b], [a]]);
  changeTimeline(g.p.store, 'movePhase', { id: feb, index: 0 });
  assert.deepEqual(readTimeline(g.p.store).phases.map((p) => p.id), [feb, jan]);
  // A phase named like another still gets an id of its own.
  assert.notEqual(changeTimeline(g.p.store, 'addPhase', { title: 'January' }).id, jan);
});

test('timeline: finishing a goal records when, and taking it back forgets it', () => {
  const g = makeGame({ git: false });
  const { a } = plan(g);
  changeTimeline(g.p.store, 'updateGoal', { id: a, status: 'done' });
  const done = readTimeline(g.p.store).phases[0].goals[0];
  assert.equal(done.status, 'done');
  assert.match(done.done, /^\d{4}-\d\d-\d\d$/);
  changeTimeline(g.p.store, 'updateGoal', { id: a, status: 'doing' });
  assert.equal(readTimeline(g.p.store).phases[0].goals[0].done, undefined);
  assert.deepEqual(progress(readTimeline(g.p.store)).all, { total: 2, done: 0, doing: 1 });
});

test('timeline: nothing is lost by accident, and bad input is refused', () => {
  const g = makeGame({ git: false });
  const { jan, a } = plan(g);
  assert.throws(() => changeTimeline(g.p.store, 'removePhase', { id: jan }), /still has goals/);
  assert.throws(() => changeTimeline(g.p.store, 'updateGoal', { id: a, status: 'finished' }), /one of todo, doing, done/);
  assert.throws(() => changeTimeline(g.p.store, 'updatePhase', { id: jan, ends: 'next week' }), /isn't a date/);
  assert.throws(() => changeTimeline(g.p.store, 'addGoal', { phase: jan, title: '  ' }), /needs a title/);
  assert.throws(() => changeTimeline(g.p.store, 'explode', {}), /no timeline change called explode/);
  // Through the op, the same reasons reach a person as ordinary errors.
  assert.throws(() => ops.timeline(g.p, null, { action: 'removePhase', id: jan }), (e) => e instanceof OpError && /still has goals/.test(e.message));
  changeTimeline(g.p.store, 'removeGoal', { id: a });
  assert.equal(readTimeline(g.p.store).phases[0].goals.length, 1);
});

test('timeline: a change made in the meantime is kept', () => {
  const g = makeGame({ git: false });
  const { jan, a } = plan(g);
  // Someone edits the file by hand between two changes from the editor.
  g.w(TIMELINE, g.read(TIMELINE).replace('Draw the sword', 'Draw the sword, by hand'));
  changeTimeline(g.p.store, 'updateGoal', { id: a, status: 'doing' });
  const titles = readTimeline(g.p.store).phases.find((p) => p.id === jan).goals.map((x) => x.title);
  assert.deepEqual(titles, ['Make the sword', 'Draw the sword, by hand']);
});

test('timeline: mk check reports what is wrong with the file', async () => {
  const g = makeGame({ git: false });
  assert.deepEqual((await check(g.reload())).filter((i) => i.code === 'timeline'), []);
  g.w(TIMELINE, [
    'phases:',
    '  - id: one',
    '    title: One',
    '    ends: 2027-03-01',
    '    goals:',
    '      - { id: g1, title: A, status: finished }',
    '      - { id: g1, title: B, about: [ghost] }',
    '  - id: two',
    '    ends: 2027-01-01',
    '',
  ].join('\n'));
  const found = (await check(g.reload())).filter((i) => i.code === 'timeline');
  const says = (severity, text) => assert.ok(found.some((i) => i.severity === severity && i.message.includes(text)), `${severity}: ${text}\n${JSON.stringify(found, null, 1)}`);
  says('error', 'is finished, which should be one of');
  says('error', 'the id g1 is used twice');
  says('warning', 'about ghost, which doesn\'t exist');
  says('error', 'phase two has no title');
  says('warning', 'phase two ends before the one above it');
  g.w(TIMELINE, 'phases: [oops');
  assert.ok(errorsOf(await check(g.reload())).some((i) => i.code === 'timeline'));
});

test('timeline: the editor gets the plan with its progress, and can change it', async (t) => {
  const g = makeGame({ git: false });
  const app = createServer(g.root);
  const port = await app.listen(0);
  t.after(() => app.close());
  const base = `http://localhost:${port}`;
  const call = (route, body) => fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
  const empty = await (await fetch(`${base}/api/state`)).json();
  assert.deepEqual(empty.timeline.phases, []);
  assert.equal((await call('op/timeline', { action: 'addPhase', title: 'Launch', ends: '2027-06-01', milestone: true })).status, 200);
  const { id } = await (await call('op/timeline', { action: 'addGoal', phase: 'launch', title: 'Ship it' })).json();
  await call('op/timeline', { action: 'updateGoal', id, status: 'done' });
  const state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.timeline.phases[0].milestone, true);
  assert.deepEqual(state.timeline.progress.phases.launch, { total: 1, done: 1, doing: 0 });
  const refused = await call('op/timeline', { action: 'removePhase', id: 'launch' });
  assert.equal(refused.status, 400);
  assert.match((await refused.json()).error, /still has goals/);
});

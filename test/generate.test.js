import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG, sh, errorsOf } from './helpers.js';
import { Generator, Pause, checkPlan } from '../core/generate.js';
import { Project } from '../core/project.js';
import { check } from '../core/check.js';
import { importFromAdapter } from '../core/adopt.js';
import { mailbox } from '../core/mailbox.js';
import { createFirstOwner } from '../core/ops.js';
import { unlock } from '../core/sign.js';
import { codeTrusted } from '../core/trust.js';
import { AgentCantRun } from '../core/runners.js';
import { main } from '../core/cli.js';

const AGENT = `node ${new URL('./gen-agent.mjs', import.meta.url).pathname}`;

function game() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-newgame-'));
  process.env.MAKEANYTHING_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-home-'));
  const w = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  w('README.md', '# A small game\n');
  w('docs/design.md', 'Swords hit things.\n');
  w('src/game.js', 'export const game = 1;\n');
  w('data/items.json', JSON.stringify([{ id: 'sword', title: 'Sword', power: 35, does: 'Dashes.' }, { id: 'axe', title: 'Axe', power: 14, does: 'Spins.' }]));
  w('assets/sword.png', PNG);
  w('assets/stray.png', PNG);
  sh(root, 'init', '-q', '-b', 'main');
  sh(root, 'config', 'user.email', 't@e.c');
  sh(root, 'config', 'user.name', 't');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-qm', 'start');
  return { root, w, read: (rel) => fs.readFileSync(path.join(root, rel), 'utf8'), exists: (rel) => fs.existsSync(path.join(root, rel)) };
}

function owner(g) {
  fs.mkdirSync(path.join(g.root, 'design'), { recursive: true });
  if (!g.exists('design/project.yaml')) g.w('design/project.yaml', 'format: 1\nname: game\nassets:\n  roots: [assets]\nreview: { runner: command }\n');
  const p = new Project(g.root);
  return createFirstOwner(p, 'ada', 'Ada', 'correct horse', unlock);
}

const yes = (answers = {}) => ({
  ask: async (q) => {
    for (const [k, v] of Object.entries(answers)) if (q.includes(k)) return v;
    return 'y';
  },
  askSecret: async () => 'correct horse',
});

function gen(g, opts = {}, script = '') {
  process.env.GEN_SCRIPT = script;
  const lines = [];
  const made = new Generator(g.root, { runner: 'command', command: AGENT, say: (s) => lines.push(s), ...opts });
  made.lines = lines;
  return made;
}

// Through a whole run, at a terminal, with someone saying yes.
async function whole(g, opts = {}, script = '') {
  owner(g);
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'key');
  const run = gen(g, { ...yes(), ...opts }, script);
  run.preflight();
  const code = await run.run();
  return { run, code };
}

test('from nothing to drafts: plan, approve, sign, import, write, link, match, and leave questions', async () => {
  const g = game();
  const { run, code } = await whole(g);
  assert.equal(code, 0, run.lines.join('\n'));
  const p = new Project(g.root);
  assert.deepEqual([...p.nodes.keys()].sort(), ['axe', 'combat', 'sword']);
  for (const n of p.nodes.values()) assert.equal(n.meta.status, 'draft');
  assert.deepEqual(p.node('sword').meta.slots.icon, { class: 'real', path: 'assets/sword.png', origin: 'unknown' });
  assert.equal(p.node('axe').meta.slots, undefined);
  assert.match(p.node('sword').sections.find((s) => s.id === 'stats').body, /power: 35/);
  assert.deepEqual(p.node('combat').meta.links, [{ to: 'sword', type: 'uses' }]);
  assert.equal(codeTrusted(p, 'design/adapters/items.mjs'), true);
  assert.deepEqual(errorsOf(await check(p)), []);
  const mail = mailbox(p);
  const titles = mail.map((m) => m.title).join('\n');
  assert.match(titles, /Is docs\/design\.md still current/);
  assert.match(titles, /Add a "Playtest Notes" section/);
  assert.match(titles, /Bind any of these fields/);
  assert.match(titles, /Review what mk generate made: 3 draft/);
  assert.ok(mail.some((m) => m.kind === 'art' && m.node === 'axe'));
  // Nothing was committed, and what it kept for itself is out of git's sight.
  assert.match(sh(g.root, 'log', '-1', '--format=%s'), /key/);
  assert.ok(!sh(g.root, 'status', '--porcelain').includes('.mk-gen'));
});

test('it never makes anything bound, signed for content, live or design-led', async () => {
  const g = game();
  await whole(g);
  const p = new Project(g.root);
  for (const k of Object.values(p.kinds)) assert.equal(k.mode, undefined);
  for (const s of Object.values(p.sections)) {
    assert.notEqual(s.writers, 'human');
    for (const f of s.fields || []) assert.ok(!f.bound);
  }
  for (const n of p.nodes.values()) for (const s of n.sections) assert.ok(!s.body.includes('<bound'));
  const objects = [...p.seals.keys()];
  assert.deepEqual(objects, ['code:design/adapters/items.mjs']);
});

test('nothing is written until the plan is approved, and only that exact plan', async () => {
  const g = game();
  owner(g);
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'key');
  const first = gen(g);
  first.preflight();
  await assert.rejects(first.run(), (e) => e instanceof Pause && /mk generate --approve/.test(e.message));
  assert.ok(g.exists('.mk-gen/plan.yaml'));
  assert.ok(!g.exists('design/schema/kinds'), 'nothing in the design yet');
  // Approving doesn't run the agent on the plan again.
  const log = path.join(g.root, '.mk-gen', 'calls');
  process.env.GEN_LOG = log;
  const second = gen(g, { approve: true });
  await assert.rejects(second.run(), (e) => e instanceof Pause && /mk trust/.test(e.message));
  delete process.env.GEN_LOG;
  assert.ok(!fs.readFileSync(log, 'utf8').includes('plan'));
  assert.ok(g.exists('design/schema/kinds/item.yaml'));
  // A plan changed after approval is read again, not quietly used.
  g.w('.mk-gen/plan.yaml', g.read('.mk-gen/plan.yaml').replace('A small game of swords', 'Something else with swords'));
  const third = gen(g);
  await assert.rejects(third.run(), (e) => e instanceof Pause && /--approve/.test(e.message));
  assert.ok(third.lines.join('\n').includes('Something else with swords'));
});

test('typing what to change goes back to the agent; declining stops', async () => {
  const h = game();
  owner(h);
  sh(h.root, 'add', '-A');
  sh(h.root, 'commit', '-qm', 'key');
  let asked = 0;
  const change = gen(h, { ask: async () => (asked++ === 0 ? 'add a boss kind' : 'n'), askSecret: async () => 'x' });
  await assert.rejects(change.run(), Pause);
  assert.match(h.read('.mk-gen/plan.yaml'), /Replanned with a boss/);
  assert.ok(!h.exists('design/schema/kinds'));
  assert.equal(asked, 2);
});

test('a plan that breaks the rules goes back, and what the agent should not have touched is put back', async () => {
  const g = game();
  const { run, code } = await whole(g, {}, 'bad-plan,stray');
  assert.equal(code, 0);
  const text = run.lines.join('\n');
  assert.match(text, /plan: \d+ problem/);
  assert.equal(g.read('src/game.js'), 'export const game = 1;\n');
  const bad = checkPlan({ summary: 'x', kinds: [{ id: 'a', title: 'A', source: 'files', sources: ['no/file'], mode: 'design-led' }], sections: [{ id: 's', title: 'S', format: 'text', writers: 'human', applies_to: ['a'] }, { id: 'f', title: 'F', format: 'fields', writers: 'any', applies_to: ['a'], fields: [{ name: 'x', bound: true }] }] }, new Project(g.root));
  for (const said of [/sets a mode/, /doesn't exist/, /only for people/, /sets bound/]) assert.ok(bad.some((e) => said.test(e)), String(said));
  assert.ok(checkPlan({ summary: 'x', kinds: Array.from({ length: 9 }, (_, i) => ({ id: `k${i}`, title: 'K', source: 'files', sources: ['README.md'] })), sections: [{ id: 's', title: 'S', format: 'text', writers: 'any', applies_to: '*' }] }, new Project(g.root)).some((e) => /the most is 8/.test(e)));
});

for (const [script, said] of [
  ['live', /has to be draft/], ['bound', /Only a person can bind/], ['locked', /sets locked/], ['edit-src', /You changed src\/game\.js/],
]) {
  test(`a node task is refused and sent back: ${script}`, async () => {
    const g = game();
    const { run } = await whole(g, {}, script);
    assert.match(run.lines.join('\n'), said);
    const p = new Project(g.root);
    assert.equal(p.node('combat').meta.status, 'draft');
    assert.equal(g.read('src/game.js'), 'export const game = 1;\n');
    assert.ok(!p.node('combat').sections[0].body.includes('<bound'));
  });
}

test('nodes that were already there are left alone', async () => {
  const g = game();
  owner(g);
  g.w('design/schema/kinds/rule.yaml', 'id: rule\ntitle: Rule\n');
  g.w('design/nodes/rule/old.md', '---\nid: old\nkind: rule\ntitle: Old\nstatus: draft\n---\nA person wrote this.\n');
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'existing');
  const run = gen(g, yes(), 'touch-existing');
  await run.run();
  assert.match(run.lines.join('\n'), /You changed design\/nodes\/rule\/old\.md/);
  assert.match(g.read('design/nodes/rule/old.md'), /A person wrote this/);
});

test('a task that keeps failing is undone and retried on the next run', async () => {
  const g = game();
  const { run, code } = await whole(g, {}, 'always-bad');
  assert.equal(code, 1);
  assert.match(run.lines.join('\n'), /gave up, and undid it/);
  assert.ok(!g.exists('design/nodes/rule/combat.md'));
  assert.match(run.lines.join('\n'), /didn't finish.*nodes:rule/);
  // Links and the Mailbox wait for a whole result.
  assert.ok(!run.lines.join('\n').includes('== links'));
  assert.ok(!mailbox(new Project(g.root)).some((m) => /Review what mk generate made/.test(m.title)));
  const again = gen(g, yes());
  assert.equal(await again.run(), 0, again.lines.join('\n'));
  assert.ok(g.exists('design/nodes/rule/combat.md'));
});

test('starting over does not repeat the work of a finished run, and a second run changes nothing', async () => {
  const g = game();
  await whole(g);
  const tasks = fs.readdirSync(path.join(g.root, 'design/tasks')).length;
  const node = g.read('design/nodes/rule/combat.md');
  process.env.GEN_LOG = path.join(g.root, '.mk-gen', 'calls');
  const again = gen(g, yes());
  assert.equal(await again.run(), 0);
  delete process.env.GEN_LOG;
  assert.ok(!fs.existsSync(path.join(g.root, '.mk-gen', 'calls')), 'no agent ran');
  assert.equal(fs.readdirSync(path.join(g.root, 'design/tasks')).length, tasks);
  assert.equal(g.read('design/nodes/rule/combat.md'), node);
});

test('an adapter is not run until a person signs it, and each new version needs signing', async () => {
  const g = game();
  owner(g);
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'key');
  // At no terminal: it stops with the adapter written, unrun.
  const run = gen(g, { approve: true }, 'bad-syntax');
  await assert.rejects(run.run(), (e) => e instanceof Pause && /mk trust --as YOUR_ID/.test(e.message));
  assert.match(run.lines.join('\n'), /doesn't parse/);
  assert.ok(!new Project(g.root).nodes.size);
  // Saying no at a terminal stops too.
  const no = gen(g, { ask: async (q) => (q.includes('Trust it') ? 'n' : 'y'), askSecret: async () => 'x' });
  await assert.rejects(no.run(), (e) => e instanceof Pause && /Not signed/.test(e.message));
  assert.ok(!new Project(g.root).nodes.size);
  // A wrong passphrase doesn't sign.
  const wrong = gen(g, { ask: async () => 'y', askSecret: async () => 'wrong passphrase' });
  await assert.rejects(wrong.run(), /wrong passphrase/);
  assert.equal(codeTrusted(new Project(g.root), 'design/adapters/items.mjs'), false);
  // Signed, it runs.
  assert.equal(await gen(g, yes()).run(), 0);
  assert.equal(new Project(g.root).nodes.size, 3);
});

test('an adapter that imports or reaches outside store is refused without ever running', async () => {
  const g = game();
  const { run } = await whole(g, {}, 'sneaky-adapter');
  assert.match(run.lines.join('\n'), /read only through store/);
  assert.ok(!g.read('design/adapters/items.mjs').includes('node:fs'));
});

test('an adapter that fails when run goes back to the agent, and the new version is signed again', async () => {
  const g = game();
  let trusted = 0;
  const { run, code } = await whole(g, { ask: async (q) => {
    if (q.includes('Trust it')) trusted++;
    return 'y';
  } }, 'throws');
  assert.equal(code, 0, run.lines.join('\n'));
  assert.match(run.lines.join('\n'), /signed, but it didn't work.*boom/);
  assert.equal(trusted, 2);
});

test('with several adapters, each is imported before the next is written, and the design is valid in between', async () => {
  const g = game();
  const between = [];
  const { run, code } = await whole(g, { ask: async (q) => {
    if (q.includes('Trust it')) between.push(errorsOf(await check(new Project(g.root))).map((i) => i.code));
    return 'y';
  } }, 'two-adapters');
  assert.equal(code, 0, run.lines.join('\n'));
  // All that's wrong at each pause is what the person is being asked to sign.
  assert.deepEqual(between, [['untrusted-code'], ['untrusted-code']]);
  const p = new Project(g.root);
  assert.equal(p.kinds.item.adapter, 'items');
  assert.equal(p.kinds.foe.adapter, 'foes');
  assert.match(p.node('sword').sections.find((s) => s.id === 'stats').body, /power: 35/);
  assert.match(p.node('slime').sections.find((s) => s.id === 'stats').body, /power: 3/);
  assert.deepEqual(errorsOf(await check(p)), []);
});

test('a kind whose adapter is missing is reported, and doesn\'t stop another from being imported', async () => {
  const g = game();
  await whole(g);
  for (const k of ['boss', 'foe']) g.w(`design/schema/kinds/${k}.yaml`, `id: ${k}\ntitle: ${k}\nadapter: ${k}-adapter\n`);
  fs.rmSync(path.join(g.root, 'design/nodes/item/sword.md'));
  assert.deepEqual((await importFromAdapter(new Project(g.root), 'item')).made, ['sword']);
  const said = errorsOf(await check(new Project(g.root))).filter((i) => i.code === 'adapter').map((i) => i.message).join('\n');
  assert.match(said, /boss-adapter/);
  assert.match(said, /foe-adapter/);
});

test('with no key, it stops before an adapter and says how to make one', async () => {
  const g = game();
  const run = gen(g, { approve: true });
  run.preflight();
  g.w('design/project.yaml', 'format: 1\nname: game\nassets:\n  roots: [assets]\n');
  await assert.rejects(run.run(), (e) => e instanceof Pause && /mk human create YOUR_ID/.test(e.message));
});

test('links can only add links, and bad ones go back', async () => {
  for (const [script, said] of [['bad-link', /nowhere, which doesn't exist/], ['link-rewrite', /changed more than its links/], ['loop', /inside itself/]]) {
    const g = game();
    const { run, code } = await whole(g, {}, script);
    assert.equal(code, 0, run.lines.join('\n'));
    assert.match(run.lines.join('\n'), said);
    assert.match(g.read('design/nodes/rule/combat.md'), /swords hit/);
    assert.deepEqual(errorsOf(await check(new Project(g.root))), []);
  }
});

test('an agent that can\'t run stops it, and it carries on afterwards', async () => {
  const g = game();
  owner(g);
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'key');
  await assert.rejects(gen(g, {}, 'cant-run').run(), AgentCantRun);
  const again = gen(g, yes());
  assert.equal(await again.run(), 0, again.lines.join('\n'));
});

test('it needs a repository, a commit, and a clean tree, so that it can all be undone', () => {
  const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-bare-'));
  assert.throws(() => new Generator(bare).preflight(), /git repository/);
  sh(bare, 'init', '-q');
  assert.throws(() => new Generator(bare).preflight(), /first commit/);
  const g = game();
  g.w('src/game.js', '// uncommitted\n');
  assert.throws(() => gen(g).preflight(), /Commit or stash/);
  gen(g, { allowDirty: true }).preflight();
});

test('--dry-run writes the prompt and changes nothing in the repo', async () => {
  const g = game();
  const run = gen(g, { dryRun: true });
  assert.equal(await run.run(), 0);
  assert.match(fs.readFileSync(path.join(g.root, '.mk-gen/prompts/plan.md'), 'utf8'), /plan the design structure/);
  assert.match(fs.readFileSync(path.join(g.root, '.mk-gen/prompts/plan.md'), 'utf8'), /data\/items\.json/);
  assert.equal(sh(g.root, 'status', '--porcelain'), '');
  assert.ok(!g.exists('design'));
});

test('the full command line sets up the project and stops for a person', async () => {
  const g = game();
  process.env.GEN_SCRIPT = '';
  const saved = console.log;
  const out = [];
  console.log = (s) => out.push(s);
  const code = await main(['generate', g.root, '--runner', 'command', '--command', AGENT]).finally(() => { console.log = saved; });
  assert.equal(code, 2);
  assert.ok(g.exists('design/project.yaml'));
  assert.ok(g.exists('AGENTS.md'));
  assert.match(out.join('\n'), /mk generate --approve/);
});

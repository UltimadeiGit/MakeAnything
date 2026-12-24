import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { makeGame, errorsOf, sh } from './helpers.js';
import { check } from '../core/check.js';
import { ops } from '../core/ops.js';
import { review, reviewReport, gatherChanges, checkVerdicts } from '../core/review.js';
import { pack, propose, allowedFile } from '../core/ci.js';
import { Project } from '../core/project.js';
import { writeWorkflow } from '../core/cli.js';

const JUDGE = { runner: 'command', command: `node ${new URL('./judge.mjs', import.meta.url).pathname}` };

function gameWithPromise() {
  const g = makeGame();
  ops.updateNode(g.reload(), g.session, { id: 'sword', status: 'live' });
  const { binding } = ops.bind(g.reload(), g.session, { id: 'sword', section: 'feel', text: 'Letting go cuts it short.' });
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'promise');
  g.base = sh(g.root, 'rev-parse', 'HEAD').trim();
  g.ref = `sword#${binding}`;
  g.codeChange = (text) => {
    g.w('src/sword.txt', text);
    sh(g.root, 'add', '-A');
    sh(g.root, 'commit', '-qm', 'code');
  };
  return g;
}

test('a change the judge clears raises nothing', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = quick\n');
  const r = await review(g.reload(), { base: g.base, ...JUDGE });
  assert.equal(r.judged, true);
  assert.deepEqual(r.flags, []);
  assert.equal(r.verdicts[0].verdict, 'clear');
  assert.deepEqual(errorsOf(await check(g.reload())), []);
});

test('a change the judge flags holds the exact diff from git and the agent\'s reason, and blocks', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = BREAK\n');
  const r = await review(g.reload(), { base: g.base, ...JUDGE });
  assert.equal(r.flags.length, 1);
  const p = g.reload();
  const flag = p.flags.get(r.flags[0]);
  assert.equal(flag.meta.binding, g.ref);
  assert.equal(flag.meta.status, 'open');
  assert.deepEqual(flag.meta.files, ['src/sword.txt']);
  assert.match(flag.body, /The change makes the dash ignore letting go/);
  assert.match(flag.body, /\+dash = BREAK/);
  assert.match(flag.body, /-dash = short/);
  assert.ok(errorsOf(await check(p)).some((e) => e.code === 'desync'));
});

test('only a person\'s approval clears a flag, and an agent cannot fake one', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = BREAK\n');
  const { flags: [id] } = await review(g.reload(), { base: g.base, ...JUDGE });
  const file = `design/flags/${id}.md`;
  const open = g.read(file);
  g.w(file, open.replace('status: open', 'status: approved'));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /approval of .* has no human signature/.test(e.message)));
  fs.rmSync(path.join(g.root, file));
  g.w(file, open);
  ops.approveFlag(g.reload(), g.session, { id });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
  // Deleting an approved flag is seen; and so is pointing an approval at other evidence.
  const approved = g.read(file);
  g.w(file, approved.replace(/diff_hash: \w+/, 'diff_hash: 0000000000000000'));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /approval of .* has changed/.test(e.message)));
  fs.rmSync(path.join(g.root, file));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /approved flag .* is gone/.test(e.message)));
});

test('"fix the code" keeps the flag and asks an agent', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = BREAK\n');
  const { flags: [id] } = await review(g.reload(), { base: g.base, ...JUDGE });
  const { task } = ops.requestFix(g.reload(), g.session, { id, note: 'Keep this.' });
  const p = g.reload();
  assert.equal(p.flags.get(id).meta.status, 'fix-requested');
  assert.equal(p.tasks.get(task).meta.assignee, 'agent');
  assert.ok(errorsOf(await check(p)).some((e) => e.code === 'desync'));
});

test('"change the design" re-signs the passage and clears the flag', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = BREAK\n');
  const { flags: [id] } = await review(g.reload(), { base: g.base, ...JUDGE });
  ops.changeDesign(g.reload(), g.session, { id, text: 'Letting go does nothing now.' });
  const p = g.reload();
  assert.match(p.node('sword').sections[0].body, /Letting go does nothing now/);
  assert.equal(p.flags.get(id).meta.outcome, 'design-changed');
  assert.deepEqual(errorsOf(await check(p)), []);
});

test('one flag per passage per branch: another push updates it', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = BREAK\n');
  const first = await review(g.reload(), { base: g.base, ...JUDGE });
  g.codeChange('dash = BREAK again\n');
  const second = await review(g.reload(), { base: g.base, ...JUDGE });
  assert.deepEqual(second.flags, first.flags);
  const p = g.reload();
  assert.equal(p.flags.size, 1);
  assert.match(p.flags.get(first.flags[0]).body, /BREAK again/);
});

test('reviews settle: merging a flag starts no endless round of pull requests', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = BREAK\n');
  const first = await review(g.reload(), { base: g.base, ...JUDGE });
  const file = `design/flags/${first.flags[0]}.md`;
  const flag = g.read(file);

  // The bot's pull request is merged, which pushes a commit, which starts another review.
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'Flag design promises at risk');
  const rerun = await review(g.reload(), { base: g.base, ...JUDGE });
  assert.match(rerun.note, /changed no code/);
  assert.equal(g.read(file), flag);

  // Even asked to judge it all again, the same evidence writes nothing, so there's no new patch.
  const forced = await review(g.reload(), { base: g.base, all: true, ...JUDGE });
  assert.deepEqual(forced.flags, first.flags);
  assert.equal(forced.unchanged, 1);
  assert.equal(g.read(file), flag);
  assert.equal(sh(g.root, 'status', '--porcelain'), '');
});

test('with no earlier commit to compare with, the last commit is judged', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = BREAK\n');
  for (const base of [undefined, '0000000000000000000000000000000000000000']) {
    const r = await review(g.reload(), { base, ...JUDGE });
    assert.equal(r.judged, true);
    assert.equal(r.flags.length, 1);
  }
});

test('a change a person has accepted is not raised again, and the judge is told of it', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = BREAK\n');
  const { flags: [id] } = await review(g.reload(), { base: g.base, ...JUDGE });
  ops.approveFlag(g.reload(), g.session, { id, note: 'This is fine.' });
  const promptFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mk-')), 'prompt');
  process.env.JUDGE_PROMPT_TO = promptFile;
  const again = await review(g.reload(), { base: g.base, ...JUDGE });
  delete process.env.JUDGE_PROMPT_TO;
  assert.deepEqual(again.flags, []);
  assert.equal(again.suppressed, 1);
  const prompt = fs.readFileSync(promptFile, 'utf8');
  assert.match(prompt, /already accepted/);
  assert.match(prompt, /This is fine/);
});

test('the judge sees RED notes near the change and doesn\'t judge notes or design files', async () => {
  const g = gameWithPromise();
  g.w('red.toml', 'name = "game"\n');
  g.w('src/sword.txt.red', '## dash\nat: 1\nkind: invariant\n\nLetting go must always end the dash.\n');
  g.w('design/nodes/item/sword.md', g.read('design/nodes/item/sword.md').replace('A quick dash.', 'A fast dash.'));
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'notes');
  const onlyNotes = await review(g.reload(), { base: g.base, ...JUDGE });
  const changed = gatherChanges(g.reload(), g.base, 'HEAD').map((c) => c.file);
  assert.deepEqual(changed, []);
  assert.match(onlyNotes.note, /changed no code/);

  g.codeChange('dash = quick\n');
  const promptFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mk-')), 'prompt');
  process.env.JUDGE_PROMPT_TO = promptFile;
  await review(g.reload(), { base: g.base, ...JUDGE });
  delete process.env.JUDGE_PROMPT_TO;
  assert.match(fs.readFileSync(promptFile, 'utf8'), /Letting go must always end the dash/);
});

test('review branches are skipped', async () => {
  const g = gameWithPromise();
  for (const branch of ['make/review/main', 'red/notes/main']) {
    const r = await review(g.reload(), { base: g.base, branch, ...JUDGE });
    assert.equal(r.judged, true);
    assert.match(r.note, /nothing to judge/);
  }
});

test('an engine update in a submodule is judged, from what changed inside it', async () => {
  const g = gameWithPromise();
  const engine = path.join(g.root, 'engine');
  fs.mkdirSync(engine);
  fs.writeFileSync(path.join(engine, 'forces.rs'), 'fn dash() {}\n');
  sh(engine, 'init', '-q', '-b', 'main');
  sh(engine, 'config', 'user.email', 't@e.c');
  sh(engine, 'config', 'user.name', 't');
  sh(engine, 'add', '-A');
  sh(engine, 'commit', '-qm', 'one');
  sh(g.root, 'add', 'engine');
  sh(g.root, 'commit', '-qm', 'add engine');
  const base = sh(g.root, 'rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(engine, 'forces.rs'), 'fn dash() { BREAK }\n');
  sh(engine, 'add', '-A');
  sh(engine, 'commit', '-qm', 'two');
  sh(g.root, 'add', 'engine');
  sh(g.root, 'commit', '-qm', 'take engine');
  const changes = gatherChanges(g.reload(), base, 'HEAD');
  assert.deepEqual(changes.map((c) => c.file), ['engine/forces.rs']);
  const r = await review(g.reload(), { base, ...JUDGE });
  assert.equal(r.flags.length, 1);
  const flag = g.reload().flags.get(r.flags[0]);
  assert.match(flag.body, /\+fn dash\(\) \{ BREAK \}/);
});

test('an agent that fails means "not judged", which is not the same as clean', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = BREAK\n');
  process.env.JUDGE_SCRIPT = 'fail';
  const r = await review(g.reload(), { base: g.base, ...JUDGE });
  delete process.env.JUDGE_SCRIPT;
  assert.equal(r.judged, false);
  assert.deepEqual(r.flags, []);
  assert.match(reviewReport(g.reload(), r), /Not judged.*does not mean the change is clean/s);
});

test('an answer it can\'t use goes back to the agent, and what stays unsettled is flagged', async () => {
  const g = gameWithPromise();
  g.codeChange('dash = quick\n');
  process.env.JUDGE_SCRIPT = 'lazy';
  const retried = await review(g.reload(), { base: g.base, ...JUDGE });
  assert.deepEqual(retried.flags, []);
  process.env.JUDGE_SCRIPT = 'garbage';
  const r = await review(g.reload(), { base: g.base, ...JUDGE });
  delete process.env.JUDGE_SCRIPT;
  assert.equal(r.flags.length, 1);
  assert.match(g.reload().flags.get(r.flags[0]).body, /no usable verdict/);
});

test('evidence can\'t be invented: a flag must cite files that changed', async () => {
  assert.ok(checkVerdicts([{ binding: 'a#b', verdict: 'flag', why: 'long enough reason here', files: ['made/up.rs'] }], ['a#b'], ['src/x.rs']).some((e) => /isn't one of the changed files/.test(e)));
  assert.ok(checkVerdicts([{ binding: 'a#b', verdict: 'maybe', why: 'long enough reason here' }], ['a#b'], []).some((e) => /must be one of/.test(e)));
  assert.ok(checkVerdicts([], ['a#b'], []).some((e) => /exactly one verdict/.test(e)));
});

test('drafts are not judged', async () => {
  const g = makeGame();
  ops.bind(g.reload(), g.session, { id: 'sword', section: 'feel', text: 'A quick dash.' });
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'x');
  const base = sh(g.root, 'rev-parse', 'HEAD').trim();
  g.w('src/sword.txt', 'BREAK\n');
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'y');
  const r = await review(g.reload(), { base, ...JUDGE });
  assert.match(r.note, /no live node/);
});

// --- one pull request ----------------------------------------------------------------------------

function fakeGh() {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-bin-'));
  const log = path.join(bin, 'gh.log');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> ${log}\n`, { mode: 0o755 });
  return { bin, log };
}

test('one pull request holds both RED\'s notes and the flags, and nothing else', async () => {
  const g = gameWithPromise();
  g.w('red.toml', 'name = "game"\n');
  g.w('src/sword.txt.red', '## file\nat: file\nkind: overview\n\nNotes.\n');
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'red');
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-remote-'));
  sh(remote, 'init', '-q', '--bare');
  sh(g.root, 'remote', 'add', 'origin', remote);
  sh(g.root, 'push', '-q', 'origin', 'main');
  const base = sh(g.root, 'rev-parse', 'HEAD').trim();
  g.codeChange('dash = BREAK\n');
  const head = sh(g.root, 'rev-parse', 'HEAD').trim();
  sh(g.root, 'push', '-q', 'origin', 'main');

  // The review job: RED corrected a note, and the judge raised a flag. A stray edit mustn't travel.
  g.w('src/sword.txt.red', '## file\nat: file\nkind: overview\n\nCorrected notes.\n');
  await review(g.reload(), { base, ...JUDGE });
  g.w('src/sword.txt', 'an agent tried to sneak this in\n');
  g.w('design/nodes/item/sword.md', g.read('design/nodes/item/sword.md').replace('Letting go', 'Tampered'));
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mk-')), 'review.patch');
  assert.equal(pack(g.reload(), out), true);
  const patch = fs.readFileSync(out, 'utf8');
  assert.match(patch, /design\/flags\/f-/);
  assert.match(patch, /src\/sword\.txt\.red/);
  assert.doesNotMatch(patch, /sneak/);
  assert.doesNotMatch(patch, /Tampered/);

  // The propose job starts from a clean checkout, with no key.
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-work-'));
  execFileSync('git', ['clone', '-q', '-b', 'main', remote, work]);
  sh(work, 'config', 'user.email', 't@e.c');
  sh(work, 'config', 'user.name', 't');
  const { bin, log } = fakeGh();
  const savedPath = process.env.PATH;
  process.env.PATH = `${bin}:${savedPath}`;
  const done = propose(new Project(work), { patch: out, onto: 'main', body: 'Report' });
  process.env.PATH = savedPath;
  assert.equal(done.from, 'make/review/main');
  assert.match(done.title, /notes.*flag/);
  assert.equal(done.files.length, 2);
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(calls.filter((c) => c.startsWith('pr create')).length, 1);
  assert.match(calls.find((c) => c.startsWith('pr create')), /--head make\/review\/main --base main/);
  assert.match(sh(remote, 'log', '--oneline', 'make/review/main', '-1'), /notes/);
  assert.equal(sh(work, 'rev-parse', 'HEAD~1').trim(), head);
});

test('the propose job refuses a patch that changes anything else', () => {
  const g = gameWithPromise();
  g.w('src/sword.txt', 'evil\n');
  const patch = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mk-')), 'bad.patch');
  sh(g.root, 'add', '-A');
  fs.writeFileSync(patch, sh(g.root, 'diff', '--cached'));
  sh(g.root, 'reset', '-q', '--hard');
  assert.throws(() => propose(g.reload(), { patch, onto: 'main', push: false }), /changes more than a review may/);
  assert.equal(allowedFile(g.reload(), 'design/flags/f-1.md'), true);
  assert.equal(allowedFile(g.reload(), 'design/nodes/item/sword.md'), false);
  assert.equal(allowedFile(g.reload(), 'x.red'), false, 'without RED, notes are not ours to take');
});

test('the workflow runs RED too where it is present, and replaces RED\'s own', () => {
  const g = gameWithPromise();
  g.w('red.toml', 'name = "game"\n');
  g.w('tools/red.mjs', '// wrapper\n');
  g.w('.github/workflows/red.yml', 'name: RED\n');
  const log = console.log;
  console.log = () => {};
  writeWorkflow(g.reload(), { 'replace-red-workflow': true, mk: 'node mk.js', branch: 'winter' });
  const without = makeGame();
  writeWorkflow(without.reload(), { mk: 'node mk.js' });
  console.log = log;
  const text = g.read('.github/workflows/makeanything.yml');
  assert.match(text, /RED: node tools\/red\.mjs/);
  assert.match(text, /\$RED review --report/);
  assert.match(text, /branches: \[winter\]/);
  assert.ok(!fs.existsSync(path.join(g.root, '.github/workflows/red.yml')));
  assert.doesNotMatch(text, /(?<!\$)\{\{/);
  const plain = without.read('.github/workflows/makeanything.yml');
  assert.doesNotMatch(plain, /\$RED/);
  assert.doesNotMatch(plain, /(?<!\$)\{\{/);
});

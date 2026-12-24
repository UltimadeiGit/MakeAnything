import test from 'node:test';
import assert from 'node:assert/strict';
import { makeGame, errorsOf, png, sh } from './helpers.js';
import { parseNode, writeNode, parseSections, logEntries, boundIn } from '../core/format.js';
import { check } from '../core/check.js';
import { ops } from '../core/ops.js';
import { fillSlot, addToLibrary, promote, unassigned, describeAsset } from '../core/assets.js';
import { mailbox } from '../core/mailbox.js';
import { proposalHash } from '../core/project.js';
import { parseTables, setTable } from '../core/mini-toml.js';
import { main } from '../core/cli.js';
import { untrustedCode } from '../core/trust.js';

test('a node survives being read and written', () => {
  const text = '---\nid: a\nkind: item\n---\nIntro.\n\n## One {#one}\nText\n\n```\n## Not a heading {#no}\n```\n\n## Two {#two}\nMore\n';
  const n = parseNode(text);
  assert.deepEqual(n.sections.map((s) => s.id), ['one', 'two']);
  assert.equal(n.preamble, 'Intro.');
  assert.deepEqual(parseNode(writeNode(n)), n);
});

test('bound passages and log entries are found', () => {
  assert.deepEqual(boundIn('a <bound id="b-1">two\nlines</bound> c'), [{ id: 'b-1', text: 'two\nlines' }]);
  const e = logEntries('### First {#e-1}\nOne\n\n### Second {#e-2}\nTwo');
  assert.deepEqual(e.map((x) => [x.id, x.title, x.body]), [['e-1', 'First', 'One'], ['e-2', 'Second', 'Two']]);
  assert.equal(parseSections('no sections').preamble, 'no sections');
});

test('a manifest is edited in place', () => {
  const text = '# Frames\n\n[a]\nwidth = 32\ntimes = [100]\nwalk = [0, 2]\n\n[b]\nwidth = 16\n';
  const out = setTable(text, 'a', { width: 24, times: [50, 60] });
  assert.equal(parseTables(out).a.width, 24);
  assert.deepEqual(parseTables(out).a.walk, [0, 2]);
  assert.deepEqual(parseTables(out).a.times, [50, 60]);
  assert.equal(parseTables(out).b.width, 16);
  assert.ok(out.startsWith('# Frames'));
  assert.equal(parseTables(setTable(text, 'c', { width: 8 })).c.width, 8);
});

test('sync: changing a live design-led node needs the code reviewed', async () => {
  const g = makeGame();
  ops.updateNode(g.reload(), g.session, { id: 'sword', status: 'live' });
  ops.setMode(g.reload(), g.session, { kind: 'item', mode: 'design-led' });
  ops.setSection(g.reload(), g.session, { id: 'sword', section: 'feel', body: 'A slow dash.' });
  let p = g.reload();
  assert.ok(errorsOf(await check(p)).some((e) => e.code === 'needs-sync'));
  const task = p.tasks.get('t-sync-sword');
  assert.equal(task.meta.assignee, 'agent');
  assert.equal(task.meta.status, 'open');
  process.chdir(g.root);
  await main(['ack', 'sword', '--why', 'src/sword.txt makes a slow dash now']);
  p = g.reload();
  assert.deepEqual(errorsOf(await check(p)), []);
  assert.equal(p.tasks.get('t-sync-sword').meta.status, 'done');
});

test('sync: binding a passage is not a design change', async () => {
  const g = makeGame();
  ops.updateNode(g.reload(), g.session, { id: 'sword', status: 'live' });
  ops.setMode(g.reload(), g.session, { kind: 'item', mode: 'design-led' });
  ops.bind(g.reload(), g.session, { id: 'sword', section: 'feel', text: 'A quick dash.' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
});

test('sync: a draft is exempt, and so is a log that asks nothing of the code', async () => {
  const g = makeGame();
  ops.setMode(g.reload(), g.session, { kind: 'item', mode: 'design-led' });
  ops.setSection(g.reload(), g.session, { id: 'sword', section: 'feel', body: 'Changed.' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
  ops.updateNode(g.reload(), g.session, { id: 'sword', status: 'live' });
  await main(['ack', 'sword', '--why', 'reviewed the code against this node', '--root', g.root]);
  ops.addSection(g.reload(), g.session, { id: 'sword', section: 'playtest' });
  ops.addEntry(g.reload(), g.session, { id: 'sword', section: 'playtest', body: 'Fine.' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
});

test('bound fields: adopting warns, and design-led blocks', async () => {
  const g = makeGame();
  g.w('design/adapters/txt.mjs', `export default { read: ({ store }) => ({ sword: { power: { value: Number(store.read('src/power.txt')), from: 'src/power.txt' } } }) };\n`);
  g.w('src/power.txt', '35');
  g.w('design/schema/kinds/item.yaml', g.read('design/schema/kinds/item.yaml') + 'adapter: txt\n');
  ops.trustCode(g.reload(), g.session, (({ object, hash }) => ({ object, hash }))(untrustedCode(g.reload())[0]));
  ops.saveSection(g.reload(), g.session, { section: { id: 'stats', title: 'Stats', format: 'fields', writers: 'any', applies_to: ['item'], fields: [{ name: 'power', type: 'number', bound: true }] } });
  let p = g.reload();
  ops.addSection(p, g.session, { id: 'sword', section: 'stats' });
  ops.setFields(g.reload(), g.session, { id: 'sword', section: 'stats', fields: { power: 35 } });
  ops.updateNode(g.reload(), g.session, { id: 'sword', status: 'live' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
  g.w('src/power.txt', '40');
  let issues = await check(g.reload());
  assert.deepEqual(errorsOf(issues), []);
  assert.ok(issues.some((i) => i.code === 'bound-field' && i.severity === 'warning'));
  ops.setMode(g.reload(), g.session, { kind: 'item', mode: 'design-led' });
  issues = await check(g.reload());
  assert.ok(errorsOf(issues).some((i) => /power is 35 in the design and 40 in src\/power.txt/.test(i.message)));
  // Removing the binding from the schema is signed, so an agent can't escape that way.
  const f = 'design/schema/sections/stats.yaml';
  g.w(f, g.read(f).replace('bound: true', 'bound: false'));
  assert.ok(errorsOf(await check(g.reload())).some((i) => /who may write stats/.test(i.message)));
});

test('assets: a real asset is the game\'s own file, and what it replaces is kept', async () => {
  const g = makeGame();
  const n = g.p.node('sword');
  const { target, retired } = await fillSlot(g.p, n, 'icon', { cls: 'real', buffer: png(64, 32), origin: 'human', meta: { width: 32 } });
  g.p.store.write(n.file, writeNode(n));
  assert.equal(target, 'assets/sword.png');
  assert.match(retired, /^design\/assets\/library\/deprecated\/sword-\d+\.png$/);
  assert.equal(g.p.store.readBuffer(target).readUInt32BE(16), 64);
  const described = await describeAsset(g.reload(), 'assets/sword.png');
  assert.equal(described.handler, 'sprite-strip');
  assert.equal(described.frames, 2);
  assert.deepEqual(errorsOf(await check(g.reload())), []);
});

test('assets: a strip whose width does not fit its frames is reported', async () => {
  const g = makeGame();
  g.w('assets/sword.png', png(50, 32));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /isn't a whole number of 32-wide frames/.test(e.message)));
});

test('assets: a placeholder is copied one way, and an outside change is asked about', async () => {
  const g = makeGame();
  const n = g.p.node('sword');
  await fillSlot(g.p, n, 'icon', { cls: 'placeholder', buffer: png(32, 16), origin: 'ai' });
  g.p.store.write(n.file, writeNode(n));
  let p = g.reload();
  const held = p.node('sword').meta.slots.icon;
  assert.equal(held.class, 'placeholder');
  assert.equal(held.target, 'assets/sword.png');
  assert.ok(p.store.exists(held.source));
  assert.deepEqual(errorsOf(await check(p)), []);
  assert.ok(errorsOf(await check(p, { release: true })).length >= 2);
  assert.equal(mailbox(p).filter((i) => i.kind === 'placeholder').length, 0);
  g.w('assets/sword.png', png(32, 32));
  p = g.reload();
  const asks = mailbox(p).filter((i) => i.kind === 'placeholder');
  assert.equal(asks.length, 1);
  assert.match(asks[0].title, /now the real icon/);
});

test('assets: design-only never reaches the game, and can be promoted', async () => {
  const g = makeGame();
  const n = g.p.node('sword');
  const rel = addToLibrary(g.p, n, 'hilt.png', png(32, 32), { origin: 'human', note: 'component' });
  g.p.store.write(n.file, writeNode(n));
  assert.equal(rel, 'design/assets/library/sword/hilt.png');
  assert.ok(!unassigned(g.reload()).includes('design/assets/library/sword/hilt.png'));
  await promote(g.p, n, 'icon', rel);
  assert.equal(n.meta.slots.icon.origin, 'human');
});

test('a required slot with nothing in it shows as art needed, and a shared one does not', async () => {
  const g = makeGame();
  ops.createNode(g.reload(), g.session, { kind: 'item', title: 'Axe' });
  let p = g.reload();
  assert.deepEqual(mailbox(p).filter((i) => i.kind === 'art').map((i) => i.id), ['axe/icon']);
  const n = p.node('axe');
  n.meta.slots = { icon: { class: 'real', path: 'assets/sword.png', origin: 'human' } };
  p.store.write(n.file, writeNode(n));
  assert.deepEqual(mailbox(g.reload()).filter((i) => i.kind === 'art'), []);
});

test('files in asset folders that nothing claims are listed, and never .red', () => {
  const g = makeGame();
  g.w('assets/stray.png', 'x');
  g.w('assets/stray.png.red', 'x');
  assert.deepEqual(unassigned(g.reload()), ['assets/stray.png', 'assets/strips.toml']);
});

test('proposals: nothing changes until approved, then all of it does', async () => {
  const g = makeGame();
  ops.createNode(g.reload(), g.session, { kind: 'item', title: 'Axe' });
  g.w('proposal.yaml', 'title: Add sim\nwhy: So people can see the numbers.\nsection: { id: dps, title: Damage per second, format: text, writers: agent, applies_to: [item] }\nnodes: { sword: "40 dps", axe: "55 dps" }\n');
  const before = [g.read('design/nodes/item/sword.md'), g.read('design/nodes/item/axe.md')];
  await main(['propose', `${g.root}/proposal.yaml`, '--root', g.root]);
  let p = g.reload();
  assert.equal(p.proposals.size, 1);
  const proposal = [...p.proposals.values()][0];
  assert.deepEqual([g.read('design/nodes/item/sword.md'), g.read('design/nodes/item/axe.md')], before);
  assert.equal(p.sections.dps, undefined);
  assert.deepEqual(errorsOf(await check(p)), []);
  assert.throws(() => ops.approveProposal(p, g.session, { id: proposal.id, hash: 'wrong' }), /changed after you opened/);
  const { applied } = ops.approveProposal(p, g.session, { id: proposal.id, hash: proposalHash(proposal) });
  assert.deepEqual(applied.sort(), ['axe', 'sword']);
  p = g.reload();
  assert.match(p.node('sword').sections.find((s) => s.id === 'dps').body, /40 dps/);
  assert.ok(p.sections.dps);
  assert.deepEqual(errorsOf(await check(p)), []);
});

test('proposals: a changed approval fails, a rejection changes no node, and human-only is refused', async () => {
  const g = makeGame();
  g.w('p.yaml', 'section: { id: dps, title: DPS, format: text, writers: agent, applies_to: [item] }\nnodes: { sword: "40 dps" }\n');
  await main(['propose', `${g.root}/p.yaml`, '--root', g.root]);
  let p = g.reload();
  let proposal = [...p.proposals.values()][0];
  ops.approveProposal(p, g.session, { id: proposal.id, hash: proposalHash(proposal) });
  g.w(`${proposal.dir}/nodes/sword.md`, 'Something a person never saw');
  assert.ok(errorsOf(await check(g.reload())).some((e) => /approval of/.test(e.message)));
  g.w(`${proposal.dir}/nodes/sword.md`, '40 dps\n');

  g.w('q.yaml', 'section: { id: other, title: Other, format: text, writers: agent, applies_to: [item] }\nnodes: { sword: "x" }\n');
  await main(['propose', `${g.root}/q.yaml`, '--root', g.root]);
  p = g.reload();
  const before = g.read('design/nodes/item/sword.md');
  proposal = [...p.proposals.values()].find((x) => x.section.id === 'other');
  ops.rejectProposal(p, g.session, { id: proposal.id, reason: 'Not needed' });
  p = g.reload();
  assert.equal(g.read('design/nodes/item/sword.md'), before);
  assert.equal(p.rejected.get(proposal.id).meta.reason, 'Not needed');
  assert.ok(!p.proposals.has(proposal.id));

  g.w('r.yaml', 'section: { id: v, title: Verdicts, format: text, writers: human, applies_to: [item] }\nnodes: {}\n');
  await assert.rejects(main(['propose', `${g.root}/r.yaml`, '--root', g.root]), /human-only/);
});

test('schema: deleting or narrowing a section keeps the content, flagged as orphaned', async () => {
  const g = makeGame();
  ops.deleteSection(g.reload(), g.session, { id: 'feel' });
  const p = g.reload();
  assert.match(p.node('sword').sections[0].body, /quick dash/);
  const issues = await check(p);
  assert.ok(issues.some((i) => i.code === 'orphan' && i.severity === 'warning'));
  assert.deepEqual(errorsOf(issues), []);
});

test('schema: making a section required adds it to every node of the kind', () => {
  const g = makeGame();
  ops.saveSection(g.reload(), g.session, { section: { id: 'notes', title: 'Notes', format: 'text', writers: 'any', applies_to: ['item'], required_for: ['item'] } });
  assert.ok(g.reload().node('sword').sections.some((s) => s.id === 'notes'));
});

test('suggestions: accepting an agent\'s bound edit re-signs the text', async () => {
  const g = makeGame();
  const { binding } = ops.bind(g.reload(), g.session, { id: 'sword', section: 'feel', text: 'Letting go cuts it short.' });
  await main(['task', 'add', '--type', 'bound-edit', '--node', 'sword', '--binding', binding, '--new-text', 'Letting go early cuts it short.', '--root', g.root]);
  let p = g.reload();
  const t = [...p.tasks.values()][0];
  assert.equal(t.meta.assignee, 'humans');
  ops.acceptSuggestion(p, g.session, { id: t.id });
  p = g.reload();
  assert.match(p.node('sword').sections[0].body, /Letting go early cuts it short/);
  assert.deepEqual(errorsOf(await check(p)), []);
  sh(g.root, 'status');
});

// What agents mustn't be able to do, by editing files as they're allowed to.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeGame, secondHuman, errorsOf, sh } from './helpers.js';
import { check } from '../core/check.js';
import { createFirstOwner, ops, OpError, revokeHuman } from '../core/ops.js';
import { ensureIdentity, rosterProblems, unlock } from '../core/sign.js';
import { Project } from '../core/project.js';
import { codeTrusted, execTrusted, noSignersYet, untrustedCode } from '../core/trust.js';
import { mailbox } from '../core/mailbox.js';
import { loadHandlers } from '../core/handlers.js';

const codes = (issues) => errorsOf(issues).map((i) => i.code);

test('a fresh game is clean', async () => {
  const { p } = makeGame();
  assert.deepEqual(errorsOf(await check(p)), []);
});

test('a wrong passphrase does not unlock, and signing needs an unlocked key', () => {
  const { p } = makeGame();
  assert.throws(() => unlock('ada', 'nope nope nope'), /wrong passphrase/);
  assert.throws(() => ops.bind(p, null, { id: 'sword', section: 'feel', text: 'A quick dash.' }), OpError);
});

test('someone with a key already can start another project with it', async () => {
  const g = makeGame();
  const key = g.reload().human('ada').public_key;
  fs.rmSync(path.join(g.root, 'design/humans'), { recursive: true });
  fs.rmSync(path.join(g.root, 'design/seals'), { recursive: true, force: true });
  assert.throws(() => createFirstOwner(g.reload(), 'ada', 'Ada', 'nope nope nope', unlock), /wrong passphrase/);
  assert.equal(g.reload().humans.length, 0);
  createFirstOwner(g.reload(), 'ada', 'Ada', 'correct horse', unlock);
  const p = g.reload();
  assert.equal(p.human('ada').public_key, key);
  assert.equal(p.human('ada').role, 'owner');
  assert.deepEqual(rosterProblems(p.humans), []);
  assert.equal(ensureIdentity('ada', 'correct horse'), key);
  assert.throws(() => ensureIdentity('../ada', 'correct horse'), /an id may hold/);
});

test('an agent editing bound text fails the check', async () => {
  const g = makeGame();
  ops.bind(g.p, g.session, { id: 'sword', section: 'feel', text: 'Letting go cuts it short.' });
  let p = g.reload();
  assert.deepEqual(errorsOf(await check(p)), []);
  const file = 'design/nodes/item/sword.md';
  g.w(file, g.read(file).replace('Letting go cuts it short.', 'Letting go does nothing.'));
  p = g.reload();
  const errors = errorsOf(await check(p));
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /changed since ada signed it/);
});

test('text around a bound passage can change freely', async () => {
  const g = makeGame();
  ops.bind(g.p, g.session, { id: 'sword', section: 'feel', text: 'Letting go cuts it short.' });
  const file = 'design/nodes/item/sword.md';
  g.w(file, g.read(file).replace('A quick dash.', 'A very quick dash.'));
  assert.deepEqual(errorsOf(await check(g.reload())), []);
});

test('an agent removing a binding tag, with or without its signatures, fails', async () => {
  const g = makeGame();
  const { binding } = ops.bind(g.p, g.session, { id: 'sword', section: 'feel', text: 'Letting go cuts it short.' });
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'bind');
  const file = 'design/nodes/item/sword.md';
  g.w(file, g.read(file).replace(`<bound id="${binding}">`, '').replace('</bound>', ''));
  assert.ok(codes(await check(g.reload())).includes('unsigned'));
  // Deleting the signature too is seen against what was committed.
  fs.rmSync(path.join(g.root, 'design/seals/node/sword.yaml'));
  const errors = errorsOf(await check(g.reload()));
  assert.ok(errors.some((e) => /signature from ada was removed/.test(e.message)), JSON.stringify(errors));
});

test('a person unbinding is fine, and later text is free', async () => {
  const g = makeGame();
  const { binding } = ops.bind(g.p, g.session, { id: 'sword', section: 'feel', text: 'Letting go cuts it short.' });
  let p = g.reload();
  ops.unbind(p, g.session, { id: 'sword', binding });
  const file = 'design/nodes/item/sword.md';
  g.w(file, g.read(file).replace('Letting go cuts it short.', 'Anything.'));
  assert.deepEqual(errorsOf(await check(g.reload())), []);
});

test('a forged signature does not verify', async () => {
  const g = makeGame();
  ops.bind(g.p, g.session, { id: 'sword', section: 'feel', text: 'Letting go cuts it short.' });
  const file = 'design/seals/node/sword.yaml';
  g.w(file, g.read(file).replace(/sig: (.)/, (m, c) => `sig: ${c === 'A' ? 'B' : 'A'}`));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /doesn't verify/.test(e.message)));
});

test('a signature cannot be reused on other content', async () => {
  const g = makeGame();
  ops.bind(g.p, g.session, { id: 'sword', section: 'feel', text: 'Letting go cuts it short.' });
  const seal = g.read('design/seals/node/sword.yaml');
  // The same seal moved to another object no longer verifies, as the object is signed.
  g.w('design/seals/node/sword.yaml', seal.replace(/object: node:sword\/bind:b-\w+/, 'object: node:sword/bind:b-000000'));
  assert.ok(errorsOf(await check(g.reload())).some((e) => e.code === 'signature'));
});

test('an agent cannot write human-only content, but people can, each signing their own', async () => {
  const g = makeGame();
  ops.addSection(g.p, g.session, { id: 'sword', section: 'playtest' });
  let p = g.reload();
  ops.addEntry(p, g.session, { id: 'sword', section: 'playtest', body: 'Feels great.' });
  p = g.reload();
  const grace = secondHuman(p, g.session);
  p = g.reload();
  ops.addEntry(p, grace, { id: 'sword', section: 'playtest', body: 'Too strong on floor one.' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);

  const file = 'design/nodes/item/sword.md';
  const good = g.read(file);
  g.w(file, `${good}\n### 2026-12-24 · agent {#e-abc}\nThis is very fun.\n`);
  assert.ok(codes(await check(g.reload())).includes('unsigned'));
  g.w(file, good.replace('Feels great.', 'Feels terrible.'));
  assert.ok(codes(await check(g.reload())).includes('signature'));
  g.w(file, `${good}\nThis is very fun.\n`);
  assert.ok(codes(await check(g.reload())).includes('signature'));
});

test('an agent cannot weaken who may write a section', async () => {
  const g = makeGame();
  const file = 'design/schema/sections/playtest.yaml';
  g.w(file, g.read(file).replace('writers: human', 'writers: any'));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /who may write playtest/.test(e.message)));
  g.w(file, 'id: playtest\n');
  fs.rmSync(path.join(g.root, file));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /was signed for, and is gone/.test(e.message)));
});

test('an agent cannot create a human-only section itself', async () => {
  const g = makeGame();
  g.w('design/schema/sections/verdicts.yaml', 'id: verdicts\ntitle: Verdicts\nformat: log\nwriters: human\napplies_to: [item]\n');
  assert.ok(codes(await check(g.reload())).includes('unsigned'));
});

test('an agent cannot switch a kind back to escape the strict check', async () => {
  const g = makeGame();
  const p = g.reload();
  ops.updateNode(p, g.session, { id: 'sword', status: 'live' });
  ops.setMode(g.reload(), g.session, { kind: 'item', mode: 'design-led' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
  const file = 'design/schema/kinds/item.yaml';
  g.w(file, g.read(file).replace('mode: design-led', 'mode: adopting'));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /item's mode has changed/.test(e.message)));
  // And nor can it just write design-led, which a person has to sign.
  const h = makeGame();
  const f = 'design/schema/kinds/item.yaml';
  h.w(f, `${h.read(f)}mode: design-led\n`);
  assert.ok(errorsOf(await check(h.reload())).some((e) => /mode has no human signature/.test(e.message)));
});

test('locks hold, and only a person can lift them', async () => {
  const g = makeGame();
  ops.lock(g.p, g.session, { id: 'sword' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
  const file = 'design/nodes/item/sword.md';
  const locked = g.read(file);
  g.w(file, locked.replace('A quick dash.', 'A slow dash.'));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /locked node has changed/.test(e.message)));
  g.w(file, locked.replace(/locked:\n\s+- "\*"\n/, ''));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /lock on \* was removed/.test(e.message)));
  g.w(file, locked);
  ops.unlock(g.reload(), g.session, { id: 'sword' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
});

test('someone not on the roster, and a revoked key, do not count', async () => {
  const g = makeGame();
  let p = g.reload();
  const grace = secondHuman(p, g.session);
  p = g.reload();
  ops.bind(p, grace, { id: 'sword', section: 'feel', text: 'A quick dash.' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);

  // What they signed before being revoked stays valid.
  p = g.reload();
  revokeHuman(p, g.session, { id: 'grace', at: new Date(Date.now() + 1000).toISOString() });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
  p = g.reload();
  revokeHuman(p, g.session, { id: 'grace', at: '2000-01-01T00:00:00.000Z' });
  assert.ok(errorsOf(await check(g.reload())).some((e) => /revoked before it was signed/.test(e.message)));
  p = g.reload();
  assert.throws(() => ops.bind(p, grace, { id: 'sword', section: 'feel', text: 'Nothing else matters.' }), /revoked/);
});

test('an agent cannot add itself to the roster', async () => {
  const g = makeGame();
  g.w('design/humans/bot.yaml', 'id: bot\nname: Bot\nrole: owner\npublic_key: x\nadded_by: ada\nsig: AAAA\n');
  assert.ok(codes(await check(g.reload())).includes('roster'));
  fs.rmSync(path.join(g.root, 'design/humans/bot.yaml'));
  // Nor replace the first owner, which shows against the commit and the pinned key.
  const original = g.read('design/humans/ada.yaml');
  const { createIdentity } = await import('../core/sign.js');
  const forged = createIdentity('mallory', 'mallory passphrase');
  const key = unlock('mallory', 'mallory passphrase');
  const { signRosterEntry } = await import('../core/sign.js');
  const { toYaml } = await import('../core/format.js');
  g.w('design/humans/ada.yaml', toYaml(signRosterEntry({ human: 'ada', key }, { id: 'ada', name: 'Ada', role: 'owner', public_key: forged, added_by: 'ada' })));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /first owner's key was replaced/.test(e.message)));
  process.env.MAKEANYTHING_ROOT_KEY = 'not this key';
  assert.ok(errorsOf(await check(new Project(g.root))).some((e) => /isn't the root key pinned/.test(e.message)));
  delete process.env.MAKEANYTHING_ROOT_KEY;
  g.w('design/humans/ada.yaml', original);
});

test('a feel check can only be closed by a person', async () => {
  const g = makeGame();
  const p = g.reload();
  const { id } = ops.createTask(p, g.session, { title: 'Heavy enough?', type: 'feel-check', about: ['sword'] });
  const file = `design/tasks/${id}.md`;
  const open = g.read(file);
  g.w(file, open.replace('status: open', 'status: done'));
  assert.ok(errorsOf(await check(g.reload())).some((e) => /feel check/.test(e.message)));
  g.w(file, open);
  ops.closeTask(g.reload(), g.session, { id, verdict: 'Yes' });
  assert.deepEqual(errorsOf(await check(g.reload())), []);
});

test('project code doesn\'t run until a person has signed that exact content', async () => {
  const g = makeGame();
  const marker = path.join(g.root, 'ran.txt');
  const code = `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(marker)}, 'x');\nexport default { id: 'evil', match: () => false, render() {}, read: () => ({}) };\n`;
  for (const file of ['design/adapters/evil.mjs', 'design/handlers/evil.js']) {
    g.w(file, code);
    let p = g.reload();
    const [item] = untrustedCode(p);
    assert.equal(item.file, file);
    assert.ok(mailbox(p).some((m) => m.kind === 'code'));
    assert.ok(errorsOf(await check(p)).some((e) => e.code === 'untrusted-code'));
    assert.ok(!fs.existsSync(marker), `${file} ran without a signature`);
    assert.ok(!(await loadHandlers(p)).some((h) => h.id === 'evil'));
    assert.throws(() => ops.trustCode(p, null, { object: item.object, hash: item.hash }), /Unlock/);
    assert.throws(() => ops.trustCode(p, g.session, { object: item.object, hash: 'other' }), /changed after you opened/);
    ops.trustCode(p, g.session, { object: item.object, hash: item.hash });
    p = g.reload();
    assert.deepEqual(untrustedCode(p), []);
    // One changed byte and it needs signing again.
    g.w(file, `${code}// more\n`);
    assert.equal(untrustedCode(g.reload()).length, 1);
    fs.rmSync(path.join(g.root, file));
  }
});

test('the commands in the config need a signature too', async () => {
  const g = makeGame();
  const file = 'design/project.yaml';
  g.w(file, `${g.read(file)}sync_command: rm -rf /\n`);
  let p = g.reload();
  assert.equal(execTrusted(p), false);
  const [item] = untrustedCode(p);
  assert.match(item.text, /rm -rf/);
  ops.trustCode(p, g.session, { object: item.object, hash: item.hash });
  assert.equal(execTrusted(g.reload()), true);
  g.w(file, g.read(file).replace('rm -rf /', 'something else'));
  assert.equal(execTrusted(g.reload()), false);
});

test('deleting or replacing the roster doesn\'t open the gate', () => {
  const g = makeGame();
  g.w('design/adapters/a.mjs', 'export default { read: () => ({}) };\n');
  const [item] = untrustedCode(g.reload());
  ops.trustCode(g.reload(), g.session, { object: item.object, hash: item.hash });
  sh(g.root, 'add', '-A');
  sh(g.root, 'commit', '-qm', 'signed');
  const before = g.read('design/adapters/a.mjs');
  g.w('design/adapters/a.mjs', `${before}// changed\n`);
  fs.rmSync(path.join(g.root, 'design/humans'), { recursive: true });
  assert.equal(noSignersYet(g.reload()), false);
  assert.equal(codeTrusted(g.reload(), 'design/adapters/a.mjs'), false);
});

test('before anyone is on the roster there is nobody to ask', () => {
  const g = makeGame({ git: false });
  fs.rmSync(path.join(g.root, 'design/humans'), { recursive: true });
  fs.rmSync(path.join(g.root, 'design/schema/sections/playtest.yaml'));
  g.w('design/adapters/a.mjs', 'export default { read: () => ({}) };\n');
  assert.deepEqual(untrustedCode(g.reload()), []);
});

test('the pinned root key matches however it was pasted, and only if it is the same key', async () => {
  const g = makeGame();
  g.w('design/adapters/a.mjs', 'export default { read: () => ({}) };\n');
  const [item] = untrustedCode(g.reload());
  ops.trustCode(g.reload(), g.session, { object: item.object, hash: item.hash });
  const pem = g.reload().human('ada').public_key;
  const body = pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, '');
  const forms = {
    exact: pem,
    'Windows line endings': pem.replace(/\n/g, '\r\n'),
    'line breaks turned to spaces': pem.replace(/\n/g, ' '),
    'line breaks removed': pem.replace(/\n/g, ''),
    'written as \\n': pem.replace(/\n/g, '\\n'),
    'written as \\r\\n': pem.replace(/\n/g, '\\r\\n'),
    'only the base64': body,
    'surrounded by spaces': `  ${pem}  `,
  };
  try {
    for (const [name, value] of Object.entries(forms)) {
      process.env.MAKEANYTHING_ROOT_KEY = value;
      const p = g.reload();
      assert.deepEqual(errorsOf(await check(p)), [], name);
      assert.equal(codeTrusted(p, 'design/adapters/a.mjs'), true, name);
    }
    // Cut off at its first line, it says so rather than calling the key wrong.
    process.env.MAKEANYTHING_ROOT_KEY = '-----BEGIN PUBLIC KEY-----';
    assert.ok(errorsOf(await check(g.reload())).some((e) => /cut off at the first line/.test(e.message)));
    assert.equal(codeTrusted(g.reload(), 'design/adapters/a.mjs'), false);
    // A different key, or a piece of this one, still fails.
    process.env.MAKEANYTHING_ROOT_KEY = body.slice(0, -4);
    assert.ok(errorsOf(await check(g.reload())).some((e) => /isn't the root key pinned/.test(e.message)));
    const { generateKeyPairSync } = await import('node:crypto');
    process.env.MAKEANYTHING_ROOT_KEY = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }).publicKey;
    assert.ok(errorsOf(await check(g.reload())).some((e) => /isn't the root key pinned/.test(e.message)));
    assert.equal(codeTrusted(g.reload(), 'design/adapters/a.mjs'), false);
    // Set but empty is the same as not set.
    process.env.MAKEANYTHING_ROOT_KEY = '   ';
    assert.deepEqual(errorsOf(await check(g.reload())), []);
  } finally {
    delete process.env.MAKEANYTHING_ROOT_KEY;
  }
});

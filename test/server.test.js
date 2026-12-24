import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { makeGame, errorsOf, png } from './helpers.js';
import { createServer } from '../server/index.js';
import { check } from '../core/check.js';
import { untrustedCode } from '../core/trust.js';

async function boot() {
  const g = makeGame();
  const app = createServer(g.root);
  const port = await app.listen(0);
  const base = `http://localhost:${port}`;
  const call = async (route, body, { token, origin = base } = {}) => {
    const res = await fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', origin, ...(token ? { 'x-mk-token': token } : {}) }, body: JSON.stringify(body || {}) });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  return { g, app, base, port, call };
}

test('signing through the API needs the token of someone who typed a passphrase', async (t) => {
  const { g, app, call } = await boot();
  t.after(() => app.close());
  const denied = await call('op/bind', { id: 'sword', section: 'feel', text: 'A quick dash.' });
  assert.equal(denied.status, 401);
  assert.ok(!g.read('design/nodes/item/sword.md').includes('<bound'));
  assert.equal((await call('op/bind', { id: 'sword', section: 'feel', text: 'A quick dash.' }, { token: 'guessed' })).status, 401);
  assert.equal((await call('unlock', { id: 'ada', passphrase: 'wrong passphrase' })).status, 400);
  const { body } = await call('unlock', { id: 'ada', passphrase: 'correct horse' });
  assert.equal((await call('op/bind', { id: 'sword', section: 'feel', text: 'A quick dash.' }, { token: body.token })).status, 200);
  assert.ok(g.read('design/nodes/item/sword.md').includes('<bound'));
  assert.deepEqual(errorsOf(await check(g.reload())), []);
  await call('lock', {}, { token: body.token });
  assert.equal((await call('op/unbind', { id: 'sword', binding: 'x' }, { token: body.token })).status, 401);
});

test('the token is never written to disk', async (t) => {
  const { g, app, call } = await boot();
  t.after(() => app.close());
  const { body } = await call('unlock', { id: 'ada', passphrase: 'correct horse' });
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === '.git' ? [] : walk(path.join(dir, e.name))) : [path.join(dir, e.name)]));
  for (const f of [...walk(g.root), ...walk(process.env.MAKEANYTHING_HOME)]) assert.ok(!fs.readFileSync(f).includes(body.token), f);
});

test('other websites cannot reach it', async (t) => {
  const { g, app, call, port } = await boot();
  t.after(() => app.close());
  assert.equal((await call('op/createTask', { title: 'x' }, { origin: 'https://evil.example' })).status, 403);
  const rebinding = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: '/api/state', headers: { host: 'evil.example' } }, (r) => { r.resume(); resolve(r.statusCode); });
  });
  assert.equal(rebinding, 403);
  assert.ok(!fs.existsSync(path.join(g.root, 'design/tasks')));
});

test('only assets are served, never the repo at large', async (t) => {
  const { app, base } = await boot();
  t.after(() => app.close());
  assert.equal((await fetch(`${base}/asset?path=assets/sword.png`)).status, 200);
  for (const rel of ['design/project.yaml', 'src/sword.txt', '../../etc/passwd', 'assets/../../../etc/passwd']) {
    assert.notEqual((await fetch(`${base}/asset?path=${encodeURIComponent(rel)}`)).status, 200, rel);
  }
  assert.ok(!(await (await fetch(`${base}/..%2f..%2fpackage.json`)).text()).includes('"makeanything"'));
});

test('the Sync button runs the project\'s command with the open agent tasks', async (t) => {
  const { g, app, call, base } = await boot();
  t.after(() => app.close());
  assert.equal((await call('sync', {})).status, 400);
  g.w('design/project.yaml', `${g.read('design/project.yaml')}sync_command: cat > synced.txt\n`);
  await call('op/createTask', { title: 'Make the dash shorter', type: 'code', assignee: 'agent', about: ['sword'] });
  assert.match((await call('sync', { node: 'sword' })).body.error, /hasn't been signed/);
  assert.ok(!fs.existsSync(path.join(g.root, 'synced.txt')));
  const [item] = untrustedCode(g.reload());
  const { body: me } = await call('unlock', { id: 'ada', passphrase: 'correct horse' });
  assert.equal((await call('op/trustCode', { object: item.object, hash: item.hash }, { token: me.token })).status, 200);
  const { body: run } = await call('sync', { node: 'sword' });
  assert.equal(run.tasks, 1);
  for (let i = 0; i < 40 && !(await (await fetch(`${base}/api/sync?id=${run.id}`)).json()).done; i++) await new Promise((r) => { setTimeout(r, 50); });
  assert.match(g.read('synced.txt'), /Make the dash shorter/);
});

// What was broken: after a file was replaced by a rename, later changes to it went unseen.
test('a change shows up live, even to a file that was replaced by a rename', async (t) => {
  const { g, app, base } = await boot();
  const abort = new AbortController();
  t.after(() => { abort.abort(); app.close(); });
  let changes = 0;
  const res = await fetch(`${base}/events`, { signal: abort.signal });
  (async () => {
    try {
      for await (const chunk of res.body) if (Buffer.from(chunk).toString().includes('change')) changes++;
    } catch { /* aborted */ }
  })();
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const file = path.join(g.root, 'assets/sword.png');
  const seen = async (what) => {
    const before = changes;
    what();
    await wait(500);
    assert.ok(changes > before);
  };
  await wait(100);
  await seen(() => fs.writeFileSync(file, png(32, 32)));
  await seen(() => g.p.store.write('assets/sword.png', png(64, 32)));
  await seen(() => fs.writeFileSync(file, png(96, 32)));
  await seen(() => g.p.store.write('assets/sword.png', png(32, 32)));
  await seen(() => fs.writeFileSync(file, png(128, 32)));
  await seen(() => g.w('design/tasks/new-folder-made-here.md', '---\nid: x\n---\n'));
  await seen(() => g.w('design/tasks/second.md', '---\nid: y\n---\n'));
});

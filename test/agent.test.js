import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeGame, sh } from './helpers.js';
import { AgentChat, claudeArgs, claudeEvent } from '../core/agent.js';
import { untrustedCode } from '../core/trust.js';
import { createServer } from '../server/index.js';
import { ops } from '../core/ops.js';
import { keyHome } from '../core/sign.js';

const AGENT = new URL('./chat-agent.mjs', import.meta.url).pathname;

function setup() {
  const g = makeGame();
  g.w('design/project.yaml', `${g.read('design/project.yaml')}agent:\n  runner: command\n  command: node ${AGENT}\n`);
  ops.trustCode(g.reload(), g.session, (({ object, hash }) => ({ object, hash }))(untrustedCode(g.reload())[0]));
  const events = [];
  const chat = new AgentChat(g.root, { emit: (e) => events.push(e) });
  const done = () => new Promise((resolve) => {
    const wait = () => (chat.turn ? setTimeout(wait, 20) : resolve(chat.saved.messages.at(-1)));
    wait();
  });
  return { g, chat, events, done };
}

test('what Claude Code prints becomes what the window shows', () => {
  const memo = {};
  assert.deepEqual(claudeEvent('not json', memo), []);
  assert.deepEqual(claudeEvent(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' }), memo), [{ type: 'session', id: 's1' }]);
  assert.deepEqual(claudeEvent(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } }), memo), [{ type: 'text', text: 'Hel' }]);
  // The whole message follows what was streamed, and mustn't say it twice.
  assert.deepEqual(claudeEvent(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hello' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'design/x.md' } }] } }), memo), [{ type: 'tool', name: 'Edit', target: 'design/x.md' }]);
  assert.deepEqual(claudeEvent(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Unstreamed' }] } }), memo), [{ type: 'text', text: 'Unstreamed' }]);
});

test('the real CLI, not logged in, gives one clear error and no stray text', () => {
  const memo = {};
  const events = fs.readFileSync(new URL('./claude-not-logged-in.jsonl', import.meta.url), 'utf8').split('\n').flatMap((l) => claudeEvent(l, memo));
  assert.deepEqual(events.filter((e) => e.type === 'text'), []);
  assert.deepEqual(events.filter((e) => e.type === 'error').map((e) => e.text), ['Not logged in · Please run /login']);
  assert.ok(events.some((e) => e.type === 'session'));
});

test('it is told the screen, the selection and unsaved drafts', async () => {
  const { chat, done } = setup();
  await chat.send('what am I looking at?', { screen: 'a node', node: 'sword', graphOpen: true, selection: { text: 'A quick dash.', where: 'Feel' }, drafts: [{ label: 'Edit Feel', text: 'half-typed' }], panel: { kind: 'desync flag', id: 'f-1' } });
  const m = await done();
  for (const said of ['Node: Sword', 'with the concept graph open', '> A quick dash.', 'in "Feel"', 'typing in "Edit Feel"', '> half-typed', 'desync flag f-1', 'what am I looking at?']) assert.ok(m.text.includes(said), said);
});

test('with sharing off, it is told none of it', async () => {
  const { chat, done } = setup();
  await chat.send('hello', { share: false, node: 'sword', selection: { text: 'secret selection' } });
  const m = await done();
  assert.ok(!m.text.includes('secret selection'));
  assert.ok(!m.text.includes('Node: Sword'));
  assert.ok(m.text.includes('turned off sharing'));
});

test('it is told exactly what changed since it last spoke, and by whom', async () => {
  const { g, chat, done } = setup();
  await chat.send('first', {});
  await done();
  const p = g.reload();
  chat.did('did setSection on sword / feel');
  ops.setSection(p, g.session, { id: 'sword', section: 'feel', body: 'A slow dash.' });
  chat.fileChanged('design/nodes/item/sword.md');
  chat.actingUntil = 0;
  g.w('design/nodes/item/other-change.md', '---\nid: other-change\nkind: item\nstatus: draft\n---\n');
  chat.fileChanged('design/nodes/item/other-change.md');
  await chat.send('second', {});
  const m = await done();
  assert.match(m.text, /they did setSection on sword \/ feel/);
  assert.match(m.text, /something outside the editor changed design\/nodes\/item\/other-change\.md/);
  assert.match(m.text, /```diff[\s\S]*-A quick dash[\s\S]*\+A slow dash/);
  // Having been told once, it isn't told again.
  await chat.send('third', {});
  const { text } = await done();
  assert.ok(!text.slice(text.lastIndexOf('## What they are looking at')).includes('+A slow dash'));
});

test('what it changes is reported, and it can\'t pass for a person', async () => {
  const { g, chat, done } = setup();
  const { binding } = ops.bind(g.reload(), g.session, { id: 'sword', section: 'feel', text: 'Letting go cuts it short.' });
  await chat.send('EDIT design/nodes/item/sword.md Letting go cuts it short.=>Changed by the agent.', {});
  const m = await done();
  assert.deepEqual(m.changed, ['design/nodes/item/sword.md']);
  assert.equal(m.problems.length, 1);
  assert.match(m.problems[0], /changed since ada signed it/);
  assert.ok(binding);
});

test('a design change waiting for its code is not reported as a breakage', async () => {
  const { g, chat, done } = setup();
  ops.updateNode(g.reload(), g.session, { id: 'sword', status: 'live' });
  ops.setMode(g.reload(), g.session, { kind: 'item', mode: 'design-led' });
  await chat.send('EDIT design/nodes/item/sword.md A quick dash.=>A slow dash.', {});
  const m = await done();
  assert.deepEqual(m.problems, []);
  assert.deepEqual(m.needsSync, ['sword']);
});

test('the answer streams, one run at a time, and can be stopped', async () => {
  const { chat, events, done } = setup();
  await chat.send('SLOW', {});
  await assert.rejects(chat.send('again', {}), /still working/);
  await new Promise((r) => { setTimeout(r, 200); });
  chat.stop();
  const m = await done();
  assert.equal(m.stopped, true);
  assert.ok(events.filter((e) => e.type === 'text').length >= 1);
  assert.ok(events.some((e) => e.type === 'finished'));
});

test('an agent that can\'t run says why, and the turn ends', async () => {
  const { g, chat, done } = setup();
  g.w('design/project.yaml', g.read('design/project.yaml').replace(`node ${AGENT}`, 'no-such-agent-here'));
  ops.trustCode(g.reload(), g.session, (({ object, hash }) => ({ object, hash }))(untrustedCode(g.reload())[0]));
  await chat.send('hello', {});
  const m = await done();
  assert.match(m.error, /isn't installed/);
  assert.equal(chat.turn, null);
});

test('the conversation is kept privately, outside the repo, and can be cleared', async () => {
  const { g, chat, done } = setup();
  await chat.send('PRIVATE-WORDS', {});
  await done();
  assert.ok(!sh(g.root, 'status', '--porcelain').includes('chat'));
  const dir = path.join(keyHome(), 'chats');
  const [file] = fs.readdirSync(dir);
  assert.ok(fs.readFileSync(path.join(dir, file), 'utf8').includes('PRIVATE-WORDS'));
  assert.equal(fs.statSync(path.join(dir, file)).mode & 0o077, 0);
  const again = new AgentChat(g.root);
  assert.equal(again.state().messages.length, 2);
  again.clear();
  assert.equal(new AgentChat(g.root).state().messages.length, 0);
});

test('through the server: an agent can\'t sign by using the same API, and a stale save is refused', async (t) => {
  const { g } = setup();
  const app = createServer(g.root);
  const port = await app.listen(0);
  t.after(() => app.close());
  const call = async (route, body) => {
    const res = await fetch(`http://localhost:${port}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: `http://localhost:${port}` }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await call('op/bind', { id: 'sword', section: 'feel', text: 'A quick dash.' })).status, 401);
  assert.match((await call('agent/preview', { view: { node: 'sword' } })).body.text, /Node: Sword/);
  const stale = await call('op/setSection', { id: 'sword', section: 'feel', body: 'Mine', base: 'What I started from, before the agent edited it' });
  assert.equal(stale.status, 409);
  assert.ok(!g.read('design/nodes/item/sword.md').includes('Mine'));
  assert.equal((await call('op/setSection', { id: 'sword', section: 'feel', body: 'Mine', base: 'A quick dash. Letting go cuts it short. Nothing else matters.' })).status, 200);
});

test('the shell switch decides which tools the agent is given', () => {
  const off = claudeArgs({ shell: false, system: 's.md' });
  const on = claudeArgs({ shell: true, system: 's.md' });
  const value = (args, flag) => args[args.indexOf(flag) + 1];
  assert.ok(!value(off, '--tools').includes('Bash'));
  assert.equal(value(off, '--permission-mode'), 'acceptEdits');
  assert.ok(off.includes('--restricted'));
  assert.ok(value(on, '--tools').includes('Bash'));
  assert.equal(value(on, '--permission-mode'), 'bypassPermissions');
  assert.ok(!on.includes('--restricted'));
  // And still off when carrying on an earlier conversation that had it on.
  assert.ok(!value(claudeArgs({ shell: false, system: 's.md', resume: 'abc' }), '--tools').includes('Bash'));
});

test('the shell starts on, is remembered, and survives a new chat', () => {
  const g = makeGame();
  const chat = new AgentChat(g.root);
  assert.equal(chat.state().shell, true);
  assert.match(chat.accessNote(), /You have a shell/);
  chat.setShell(false);
  assert.match(chat.accessNote(), /turned your shell off/);
  chat.clear();
  assert.equal(new AgentChat(g.root).state().shell, false);
});

test('turning the shell off stops a run that still has it', async () => {
  const { chat, done, g } = setup();
  g.w('design/project.yaml', g.read('design/project.yaml').replace('runner: command', 'runner: command'));
  await chat.send('SLOW', {});
  await new Promise((r) => { setTimeout(r, 150); });
  // The stand-in uses the command runner, where the switch isn't offered, so this is exercised as it would be for Claude Code.
  chat.shellMode = () => 'switch';
  chat.setShell(false);
  const m = await done();
  assert.equal(m.cutOff, true);
});

test('the switch is only offered where it can be enforced', () => {
  const { chat, g } = setup();
  assert.equal(chat.state().shellMode, 'command');
  g.w('design/project.yaml', g.read('design/project.yaml').replace('runner: command', 'runner: codex'));
  assert.equal(chat.state().shellMode, 'none');
});

test('an agent naming its own command can\'t get it run', async () => {
  const { chat, g, done } = setup();
  g.w('design/project.yaml', g.read('design/project.yaml').replace(`node ${AGENT}`, `node ${AGENT} --something-new`));
  await chat.send('hello', {});
  assert.match((await done()).error, /has not been signed/);
});

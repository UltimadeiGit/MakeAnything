// The agent in the editor's floating window. It's an agent like any other: it reads and edits files,
// and has no way to sign. What's new is that it's told what the person is doing, which comes from
// three places: what the browser says is on screen, what the server saw them do, and how the
// design's files have changed since the agent last spoke.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { keyHome } from './sign.js';
import { newId, slug } from './format.js';
import { Project } from './project.js';
import { check } from './check.js';
import { mailbox } from './mailbox.js';
import { runAgent, spawnCli } from './runners.js';
import { execTrusted } from './trust.js';

const ACTIVITY_KEPT = 60;
const DIFF_CHARS = 9000;
const DRAFT_CHARS = 2000;
const HISTORY_TURNS = 12;
const TOOLS = 'Read,Glob,Grep,Write,Edit';
const MK = `node "${fileURLToPath(new URL('../cli/mk.js', import.meta.url))}"`;

// The one place the shell switch takes effect. Off, the CLI isn't given any tool that runs commands,
// and --restricted also leaves out the project's hooks. On, commands run with no prompt to answer,
// because there's nobody at a terminal here to answer one.
export function claudeArgs({ shell, system, model, resume }) {
  return ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', shell ? 'bypassPermissions' : 'acceptEdits',
    '--tools', shell ? `${TOOLS},Bash` : TOOLS,
    ...(shell ? [] : ['--restricted']), '--strict-mcp-config',
    '--append-system-prompt-file', system,
    ...(model ? ['--model', model] : []), ...(resume ? ['--resume', resume] : [])];
}

const chatFile = (root) => path.join(keyHome(), 'chats', `${slug(root)}.json`);

function words(command) {
  return [...String(command).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

// Turns one line of Claude Code's stream into what the window shows. Kept apart so it can be tested.
export function claudeEvent(line, memo = {}) {
  let e;
  try {
    e = JSON.parse(line);
  } catch {
    return [];
  }
  const out = [];
  if (e.type === 'system' && e.subtype === 'init' && e.session_id) out.push({ type: 'session', id: e.session_id });
  if (e.type === 'stream_event' && e.event?.type === 'content_block_delta' && e.event.delta?.type === 'text_delta') {
    memo.streamed = true;
    out.push({ type: 'text', text: e.event.delta.text });
  }
  if (e.type === 'assistant') {
    for (const block of e.message?.content || []) {
      if (block.type === 'tool_use') out.push({ type: 'tool', name: block.name, target: block.input?.file_path || block.input?.path || block.input?.pattern || block.input?.command || '' });
      else if (block.type === 'text' && !memo.streamed && !e.error) out.push({ type: 'text', text: block.text });
    }
    // A new message may stream on its own, or not.
    memo.streamed = false;
  }
  if (e.type === 'result') {
    if (e.session_id) out.push({ type: 'session', id: e.session_id });
    if (e.is_error) out.push({ type: 'error', text: e.result || (e.errors || []).join('; ') || 'The agent reported an error' });
  }
  return out;
}

export class AgentChat {
  constructor(root, { emit = () => {} } = {}) {
    this.root = root;
    this.emit = emit;
    this.child = null;
    this.turn = null;
    this.activity = [];
    this.actingUntil = 0;
    this.seen = new Map();
    const file = chatFile(root);
    this.saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { session: null, messages: [] };
    this.snapshot = this.readDesign();
  }

  config() {
    const p = new Project(this.root);
    return { runner: 'claude-code', ...(p.config.agent || {}) };
  }

  // --- what the person is doing ----------------------------------------------------------------

  // A person acted through the editor. Whatever changes on disk just now was them.
  did(what) {
    this.actingUntil = Date.now() + 800;
    this.note('you', what);
  }

  // A file changed, and nothing says why unless the editor or the agent is at work.
  fileChanged(rel) {
    if (/(^|\/)design\/seals\//.test(rel) || rel.endsWith('.tmp')) return;
    const who = Date.now() < this.actingUntil ? 'you' : this.child ? 'agent' : 'outside';
    const key = `${who}:${rel}`;
    if (Date.now() - (this.seen.get(key) || 0) < 2000) return;
    this.seen.set(key, Date.now());
    this.note(who, `changed ${rel}`, rel);
    if (this.turn && who === 'agent' && !this.turn.changed.includes(rel)) {
      this.turn.changed.push(rel);
      this.emit({ type: 'changed', id: this.turn.id, path: rel });
    }
  }

  note(who, what, file) {
    this.activity.push({ who, what, file, at: new Date().toISOString() });
    if (this.activity.length > ACTIVITY_KEPT) this.activity.shift();
  }

  // Text files of the design, to say exactly what changed between one turn and the next.
  readDesign() {
    const p = new Project(this.root);
    const out = new Map();
    for (const f of p.store.list('design')) {
      if (/\.(md|ya?ml|json|toml)$/.test(f) && !f.startsWith('design/seals/')) out.set(f, p.store.read(f));
    }
    return out;
  }

  changedFiles(now = this.readDesign()) {
    return [...new Set([...now.keys(), ...this.snapshot.keys()])].filter((f) => now.get(f) !== this.snapshot.get(f)).sort();
  }

  editsSinceLastTurn() {
    const now = this.readDesign();
    const changed = this.changedFiles(now);
    if (!changed.length) return { files: [], diff: '' };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-diff-'));
    let diff = '';
    try {
      for (const f of changed) {
        const a = path.join(dir, 'before', f);
        const b = path.join(dir, 'after', f);
        fs.mkdirSync(path.dirname(a), { recursive: true });
        fs.mkdirSync(path.dirname(b), { recursive: true });
        fs.writeFileSync(a, this.snapshot.get(f) ?? '');
        fs.writeFileSync(b, now.get(f) ?? '');
        const r = spawnSync('git', ['diff', '--no-index', '--no-color', '-U1', '--', `before/${f}`, `after/${f}`], { cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 });
        diff += r.stdout || '';
        if (diff.length > DIFF_CHARS) break;
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    const cut = diff.length > DIFF_CHARS;
    return { files: changed, diff: `${diff.slice(0, DIFF_CHARS)}${cut ? '\n... more; read the files themselves' : ''}` };
  }

  // Everything the agent is told about the moment. The window can show this exactly as it is.
  async describe(view = {}) {
    const p = new Project(this.root);
    const lines = [this.accessNote(), ''];
    if (view.share === false) return `${lines.join('\n')}They have turned off sharing their view for this message.`;
    lines.push('## What they are looking at', '');
    lines.push(`- Screen: ${view.screen || 'unknown'}${view.graphOpen ? ', with the concept graph open beside it' : ''}`);
    if (view.node) {
      const n = p.node(view.node);
      if (n) lines.push(`- Node: ${n.meta.title || n.id} (\`${n.file}\`), kind ${n.meta.kind}, status ${n.meta.status}`);
    }
    if (view.panel) lines.push(`- Open panel: ${view.panel.kind} ${view.panel.id}${view.panel.file ? ` (\`${view.panel.file}\`)` : ''}`);
    if (view.selection?.text) lines.push('', `They have selected this${view.selection.where ? ` in "${view.selection.where}"` : ''}:`, '', `> ${String(view.selection.text).replace(/\n/g, '\n> ')}`);
    for (const d of view.drafts || []) lines.push('', `They are typing in "${d.label}", not saved yet:`, '', `> ${String(d.text).slice(0, DRAFT_CHARS).replace(/\n/g, '\n> ')}`);
    if (view.recent?.length > 1) lines.push('', `Before this they were on: ${view.recent.slice(0, -1).join(', ')}`);

    const since = this.lastTurnAt || '';
    const acts = this.activity.filter((a) => a.at > since && !(a.who === 'agent')).slice(-20);
    if (acts.length) {
      lines.push('', '## What has happened since you last spoke', '');
      for (const a of acts) lines.push(`- ${a.at.slice(11, 19)} ${a.who === 'you' ? 'they' : 'something outside the editor'} ${a.what}`);
    }
    const { diff } = this.editsSinceLastTurn();
    if (diff) lines.push('', 'The changes to the design, exactly:', '', '```diff', diff.trimEnd(), '```');

    const mail = mailbox(p);
    const counts = {};
    for (const m of mail) counts[m.kind] = (counts[m.kind] || 0) + 1;
    const errors = (await check(p)).filter((i) => i.severity === 'error');
    lines.push('', '## The state of the design', '', `- ${p.nodes.size} nodes. Mailbox: ${mail.length ? Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ') : 'empty'}`);
    if (errors.length) {
      lines.push(`- \`mk check\` reports ${errors.length} error(s):`);
      for (const e of errors.slice(0, 8)) lines.push(`  - ${e.target}: ${e.message}`);
    } else lines.push('- `mk check` is clean');
    return lines.join('\n');
  }

  // The switch in the window decides this, and it only means something where it can be enforced.
  shellMode() {
    const { runner } = this.config();
    return runner === 'claude-code' ? 'switch' : runner === 'command' ? 'command' : 'none';
  }

  get shell() {
    return this.saved.shell !== false;
  }

  accessNote() {
    const mode = this.shellMode();
    if (mode === 'switch' && this.shell) return `## What you can do\n\nYou have a shell, on their machine. Use it to run tests, the game's tools and \`${MK}\`. Don't commit, push, delete or install anything unless they ask you to.`;
    if (mode === 'switch') return '## What you can do\n\nThey have turned your shell off: you can read and edit files, and can\'t run anything. If running something would help, say what, and they can do it or turn the shell on.';
    if (mode === 'none') return '## What you can do\n\nYou can only answer here. You can\'t edit files or run anything.';
    return `## What you can do\n\nTo run MakeAnything's commands, use \`${MK}\`.`;
  }

  // Turning it off can't wait for the next message: the run in progress still has its shell.
  setShell(on) {
    this.saved.shell = !!on;
    this.save();
    if (!on && this.turn && this.child && this.shellMode() === 'switch') {
      this.cutOff = true;
      this.stop();
    }
    this.emit({ type: 'shell', on: !!on });
    return { on: !!on };
  }

  // --- the chat --------------------------------------------------------------------------------

  state() {
    const { runner } = this.config();
    return { messages: this.saved.messages, running: !!this.child || !!this.turn, turn: this.turn, runner, shell: this.shell, shellMode: this.shellMode() };
  }

  save() {
    const file = chatFile(this.root);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(this.saved, null, 1), { mode: 0o600 });
  }

  clear() {
    if (this.turn) throw new Error('The agent is still working');
    this.saved = { session: null, messages: [], shell: this.saved.shell };
    this.save();
    this.emit({ type: 'cleared' });
  }

  system() {
    const p = new Project(this.root);
    return fs.readFileSync(new URL('../prompts/chat.md', import.meta.url), 'utf8').replaceAll('{{name}}', p.config.name);
  }

  transcript() {
    return this.saved.messages.slice(-HISTORY_TURNS).map((m) => `${m.role === 'user' ? 'They said' : 'You said'}: ${m.text}`).join('\n\n');
  }

  async send(text, view) {
    if (this.turn) throw new Error('The agent is still working. Stop it first, or wait');
    const message = String(text || '').trim();
    if (!message) throw new Error('There\'s nothing to send');
    const context = await this.describe(view);
    this.saved.messages.push({ id: newId('m'), role: 'user', text: message, at: new Date().toISOString(), context });
    this.turn = { id: newId('m'), role: 'agent', text: '', tools: [], changed: [], at: new Date().toISOString() };
    this.save();
    this.emit({ type: 'started', turn: this.turn, message: this.saved.messages.at(-1) });
    this.errorsBefore = await this.errorKeys();
    this.lastTurnAt = new Date().toISOString();
    this.snapshot = this.readDesign();
    this.run(message, context).catch((e) => this.finish({ error: e.message }));
    return { id: this.turn.id };
  }

  async errorKeys() {
    const issues = await check(new Project(this.root));
    return new Set(issues.filter((i) => i.severity === 'error').map((i) => `${i.target}|${i.message}`));
  }

  apply(event) {
    const { turn } = this;
    if (!turn) return;
    if (event.type === 'session') {
      this.saved.session = event.id;
    } else if (event.type === 'text') {
      turn.text += event.text;
      this.emit({ type: 'text', id: turn.id, text: event.text });
    } else if (event.type === 'tool') {
      const isFile = event.name !== 'Bash' && event.target;
      const tool = { name: event.name, target: isFile ? path.relative(this.root, path.resolve(this.root, event.target)) : event.target };
      turn.tools.push(tool);
      this.emit({ type: 'tool', id: turn.id, tool });
    } else if (event.type === 'error') {
      this.turnError = event.text;
    }
  }

  run(message, context) {
    const { runner, model, command } = this.config();
    const prompt = `${context}\n\n## Their message\n\n${message}`;
    this.turnError = null;
    if (runner === 'claude-code') return this.runClaude(prompt, model);
    const full = `${this.system()}\n\n## The conversation so far\n\n${this.transcript() || '(none)'}\n\n${prompt}`;
    if (runner === 'command') {
      if (!execTrusted(new Project(this.root))) return this.finish({ error: 'The agent command in design/project.yaml has not been signed. Read and trust it in the Mailbox first.' });
      return this.runCommand(full, command);
    }
    // The others answer in one go, and can't edit: they have no streaming or write preset here.
    return runAgent(full, { runner, model, cwd: this.root }).then((answer) => {
      this.apply({ type: 'text', text: answer });
      return this.finish({});
    });
  }

  spawnTurn(argv, input, onLine, { raw = false } = {}) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawnCli(argv, { cwd: this.root, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        resolve({ spawnError: e.message });
        return;
      }
      this.child = child;
      let tail = '';
      let err = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        if (raw) {
          onLine(d);
          return;
        }
        tail += d;
        const parts = tail.split('\n');
        tail = parts.pop();
        parts.forEach(onLine);
      });
      child.stderr.on('data', (d) => { err += d; });
      child.on('error', (e) => resolve({ spawnError: e.code === 'ENOENT' ? `${argv[0]} isn't installed on this machine` : e.message }));
      child.on('close', (code, signal) => {
        if (!raw && tail) onLine(tail);
        this.child = null;
        resolve({ code, signal, err });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  }

  async runClaude(prompt, model) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-chat-'));
    const system = path.join(dir, 'system.md');
    fs.writeFileSync(system, this.system());
    const start = (resume, input) => {
      const memo = {};
      return this.spawnTurn(claudeArgs({ shell: this.shell, system, model, resume }), input, (line) => { for (const event of claudeEvent(line, memo)) this.apply(event); });
    };
    try {
      let out = await start(this.saved.session, prompt);
      // A session can't always be resumed. Start again, telling it what was said.
      if (this.saved.session && out.code && !this.turn.text && !out.signal) {
        this.turnError = null;
        this.saved.session = null;
        out = await start(null, `## The conversation so far\n\n${this.transcript()}\n\n${prompt}`);
      }
      return this.finish(this.outcome(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  async runCommand(prompt, command) {
    if (!command) return this.finish({ error: 'The command runner needs agent.command in design/project.yaml' });
    const out = await this.spawnTurn(words(command), prompt, (chunk) => this.apply({ type: 'text', text: chunk }), { raw: true });
    return this.finish(this.outcome(out));
  }

  outcome(out) {
    if (out.spawnError) return { error: out.spawnError };
    if (out.signal) return { stopped: true };
    if (this.turnError) return { error: this.turnError };
    if (out.code) return { error: (out.err || `The agent exited with ${out.code}`).trim().slice(-600) };
    return {};
  }

  stop() {
    this.child?.kill('SIGTERM');
  }

  // Says what the turn did, and whether it broke anything.
  async finish({ error, stopped }) {
    const { turn } = this;
    if (!turn) return;
    if (error) turn.error = error;
    if (stopped) turn.stopped = true;
    if (this.cutOff) turn.cutOff = true;
    this.cutOff = false;
    // The watcher is a moment behind, so take what really changed from the files.
    const { files } = this.editsSinceLastTurn();
    turn.changed = [...new Set([...turn.changed, ...files])];
    const before = this.errorsBefore || new Set();
    const issues = await check(new Project(this.root));
    const fresh = issues.filter((i) => i.severity === 'error' && !before.has(`${i.target}|${i.message}`));
    // A design change waiting for its code is the normal next step. Anything else is a real problem.
    turn.problems = fresh.filter((i) => i.code !== 'needs-sync').map((i) => `${i.target}: ${i.message}`);
    turn.needsSync = fresh.filter((i) => i.code === 'needs-sync').map((i) => i.target.split('/').pop().replace(/\.md$/, ''));
    this.snapshot = this.readDesign();
    this.saved.messages.push(turn);
    this.turn = null;
    this.save();
    this.emit({ type: 'finished', message: turn });
  }
}

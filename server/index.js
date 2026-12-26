// The local server behind the editor. It only listens on this machine. A private key stays in its
// memory once someone has typed their passphrase, and only the browser tab that did so holds the
// token to use it, so an agent on the same machine can't sign by calling this API.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Project, proposalHash } from '../core/project.js';
import { check, boundValues, modeOf } from '../core/check.js';
import { mailbox } from '../core/mailbox.js';
import { assetsOf, assetView, fillSlot, addToLibrary, promote, unassigned, gamePath } from '../core/assets.js';
import { handlerContext, loadHandlers, builtInHandlerFile } from '../core/handlers.js';
import { createFirstOwner, ops, OpError, addHuman, revokeHuman } from '../core/ops.js';
import { createIdentity, localIdentities, unlock } from '../core/sign.js';
import { keyHome } from '../core/sign.js';
import { fromYaml, slug, writeNode, syncHash } from '../core/format.js';
import { Store } from '../core/store.js';
import { isRepo, tryGit } from '../core/git.js';
import { hasRed } from '../core/red.js';
import { AgentChat } from '../core/agent.js';
import { codeItem, execTrusted } from '../core/trust.js';
import { readTimeline, progress } from '../core/timeline.js';

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.json': 'text/plain; charset=utf-8', '.toml': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };
const MAX_UPLOAD = 256 * 1024 * 1024;
// A placeholder is shown as the game has it, at its game path, so that its manifest entry applies.
const shown = (a) => (a.class === 'placeholder' && a.target ? { ...a, source: a.path, path: a.target } : a);

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (d) => {
      size += d.length;
      if (size > MAX_UPLOAD) {
        reject(new OpError('That file is too large'));
        req.destroy();
      } else parts.push(d);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

// Every picture on a page asks for this, so it reads one small file and not the whole project.
const assetRoots = (store) => fromYaml(store.read('design/project.yaml'))?.assets?.roots || ['assets'];

// What the agent is told a person just did: names, never the full text, which the diff shows anyway.
function describeOp(name, args) {
  const parts = [args.action, args.id, args.section?.id ?? args.section, args.kind?.id ?? args.kind, args.title, args.mode, args.status].filter((x) => typeof x === 'string');
  const said = args.text ? ` "${String(args.text).slice(0, 80)}"` : '';
  return `did ${name}${parts.length ? ` on ${parts.join(' / ')}` : ''}${said}`;
}

const json = (res, status, value) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
};

export function createServer(root, { log = () => {} } = {}) {
  const sessions = new Map();
  const listeners = new Set();
  const syncRuns = new Map();
  const chat = new AgentChat(root, { emit: (event) => {
    for (const res of listeners) res.write(`event: agent\ndata: ${JSON.stringify(event)}\n\n`);
  } });

  const load = () => new Project(root);
  const sessionOf = (req) => sessions.get(req.headers['x-mk-token']) || null;

  function nodeSummary(p, n, handlers, context) {
    const kind = p.kinds[n.meta.kind];
    const assets = assetsOf(n).map((a) => assetView(shown(a), handlers, context));
    const flagsOpen = [...p.flags.values()].filter((f) => f.meta.status !== 'approved' && f.meta.binding.startsWith(`${n.id}#`)).length;
    return {
      id: n.id, kind: n.meta.kind, title: n.meta.title || n.id, status: n.meta.status, links: n.meta.links || [],
      sections: n.sections.map((s) => s.id), assets, flagsOpen,
      missing: Object.entries(kind?.slots || {}).filter(([slot, rule]) => !n.meta.slots?.[slot] && !rule.optional).map(([slot]) => slot),
      standing: n.sections.find((s) => s.id === 'standing') ? n.sections.find((s) => s.id === 'standing').body : undefined,
      parent: (n.meta.links || []).find((l) => l.type === 'part-of')?.to,
    };
  }

  // A plan that can't be read shows as none here. `mk check` says what's wrong with it.
  function timelineOf(p) {
    try {
      const t = readTimeline(p.store);
      return { ...t, progress: progress(t) };
    } catch {
      return { phases: [], progress: progress({ phases: [] }), broken: true };
    }
  }

  async function state(req) {
    const p = load();
    const handlers = await loadHandlers(p);
    const context = handlerContext(p);
    const issues = await check(p);
    const session = sessionOf(req);
    return {
      project: { name: p.config.name, root: p.root, red: hasRed(p), git: isRepo(p.root), syncCommand: !!p.config.sync_command },
      kinds: Object.values(p.kinds).map(({ _file, ...k }) => ({ ...k, mode: modeOf(k), title: k.title || k.id })),
      sections: Object.values(p.sections).map(({ _file, ...s }) => s),
      linkTypes: p.linkTypes,
      nodes: [...p.nodes.values()].map((n) => nodeSummary(p, n, handlers, context)),
      mailbox: mailbox(p, { human: session?.human }),
      issues,
      humans: p.humans.map((h) => ({ id: h.id, name: h.name, role: h.role, revoked_at: h.revoked_at })),
      session: session ? { human: session.human } : null,
      localIdentities: localIdentities(),
      proposals: [...p.proposals.values()].filter((x) => x.meta.status === 'pending').map((x) => ({ id: x.id, section: x.section, nodes: Object.keys(x.nodes), title: x.meta.title })),
      timeline: timelineOf(p),
      handlers: [...new Set(handlers.map((h) => h.id))].map((id) => ({ id, source: handlers.find((h) => h.id === id)._source || null })),
    };
  }

  async function nodeDetail(id) {
    const p = load();
    const n = p.node(id);
    if (!n) throw new OpError(`no node called ${id}`);
    const handlers = await loadHandlers(p);
    const context = handlerContext(p);
    let values = {};
    try { values = await boundValues(p, { onError() {} }); } catch { /* reported by the check */ }
    const pending = [...p.proposals.values()].filter((x) => x.meta.status === 'pending' && id in x.nodes).map((x) => ({ id: x.id, title: x.meta.title, section: x.section, body: x.nodes[id], hash: proposalHash(x), created_by: x.meta.created_by }));
    const incoming = [...p.nodes.values()].filter((o) => (o.meta.links || []).some((l) => l.to === id)).map((o) => ({ id: o.id, title: o.meta.title, type: o.meta.links.find((l) => l.to === id).type }));
    const kind = p.kinds[n.meta.kind];
    const slots = Object.entries(kind?.slots || {}).map(([name, rule]) => ({ name, rule, target: gamePath(p, n, name), held: n.meta.slots?.[name] || null }));
    for (const [name, held] of Object.entries(n.meta.slots || {})) if (!slots.some((s) => s.name === name)) slots.push({ name, rule: {}, target: gamePath(p, n, name), held });
    return {
      id, file: n.file, meta: n.meta, preamble: n.preamble, sections: n.sections, values: values[id] || {}, pending, incoming, slots,
      assets: assetsOf(n).map((a) => assetView(shown(a), handlers, context)),
      flags: [...p.flags.values()].filter((f) => f.meta.binding.startsWith(`${id}#`)).map(flagView(p)),
      tasks: [...p.tasks.values()].filter((t) => (t.meta.about || []).includes(id)).map(({ id: tid, meta, body }) => ({ id: tid, meta, body })),
      synced: n.meta.synced === syncHash(n, p.sections),
      mode: modeOf(kind),
      issues: (await check(p)).filter((i) => i.target === n.file),
    };
  }

  const flagView = (p) => (f) => {
    const hit = p.binding(f.meta.binding);
    const why = f.body.match(/## Why\n([\s\S]*?)\n\n## Change/)?.[1]?.trim() || '';
    const diff = f.body.match(/## Change\n(`{3,})diff\n([\s\S]*?)\n\1\s*$/)?.[2] || '';
    return { id: f.id, meta: f.meta, why, diff, passage: hit?.text || null, sectionTitle: hit?.section.title || null, node: f.meta.binding.split('#')[0], nodeTitle: hit?.node.meta.title };
  };

  function feed() {
    const p = load();
    const out = { commits: [], working: [], git: isRepo(root) };
    if (!out.git) return out;
    const file = path.join(keyHome(), 'seen', `${slug(root)}.txt`);
    const seen = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
    const range = seen && tryGit(root, 'cat-file', '-t', seen) ? `${seen}..HEAD` : '-30';
    const log_ = tryGit(root, 'log', range, '--format=%H%x1f%an%x1f%aI%x1f%s%x1f%(trailers:key=Co-Authored-By,valueonly,separator=%x2C)', '--name-status', '--', 'design', ...p.config.assets.roots) || '';
    for (const chunk of log_.split(/\n(?=[0-9a-f]{40}\x1f)/).filter(Boolean)) {
      const [head, ...files] = chunk.split('\n');
      const [hash, author, at, subject, coauthor] = head.split('\x1f');
      out.commits.push({
        hash, author, at, subject, agent: /claude|agent|bot|codex|gemini/i.test(`${author} ${coauthor}`),
        files: files.filter(Boolean).map((l) => { const [status, ...rest] = l.split('\t'); return { status, path: rest.at(-1) }; }),
      });
    }
    for (const line of (tryGit(root, 'status', '--porcelain', '--', 'design', ...p.config.assets.roots) || '').split('\n').filter(Boolean)) {
      out.working.push({ status: line.slice(0, 2).trim(), path: line.slice(3) });
    }
    out.head = tryGit(root, 'rev-parse', 'HEAD')?.trim();
    return out;
  }

  function diffOf(rel, hash) {
    if (hash) return tryGit(root, 'show', '--format=', hash, '--', rel) || '';
    return tryGit(root, 'diff', 'HEAD', '--', rel) || '';
  }

  function notify() {
    for (const res of listeners) res.write('data: change\n\n');
  }

  // Live updates, from whoever changed the files: a person, an agent, or an art tool. This watches
  // each folder itself. Node's recursive watcher follows individual files, so it goes deaf to a file
  // that has been replaced by a rename, which is how this tool and many art tools save.
  const watchers = new Map();
  let timer = null;
  function changed(dir, name) {
    if (name) chat.fileChanged(path.relative(root, path.join(dir, String(name))).split(path.sep).join('/'));
    clearTimeout(timer);
    timer = setTimeout(() => {
      rescan();
      notify();
    }, 150);
  }
  function watchRoots() {
    return ['design', ...assetRoots(new Store(root))].map((d) => path.join(root, d)).filter((d) => fs.existsSync(d));
  }
  function rescan() {
    const seen = new Set();
    const walk = (dir) => {
      seen.add(dir);
      if (!watchers.has(dir)) {
        try {
          const watcher = fs.watch(dir, (_, name) => changed(dir, name));
          watcher.on('error', () => { watcher.close(); watchers.delete(dir); });
          watchers.set(dir, watcher);
        } catch { return; }
      }
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) walk(path.join(dir, entry.name));
    };
    for (const r of watchRoots()) walk(r);
    for (const [dir, watcher] of watchers) {
      if (!seen.has(dir)) {
        watcher.close();
        watchers.delete(dir);
      }
    }
  }

  function runSync(p, nodeId) {
    const command = p.config.sync_command;
    if (!command) throw new OpError('Set sync_command in design/project.yaml to say which agent does this');
    if (!execTrusted(p)) throw new OpError('sync_command hasn\'t been signed. Read and trust it in the Mailbox first');
    const id = crypto.randomBytes(3).toString('hex');
    const open = [...p.tasks.values()].filter((t) => t.meta.status === 'open' && t.meta.assignee === 'agent' && (!nodeId || (t.meta.about || []).includes(nodeId)));
    const prompt = `Do these tasks from design/tasks. Read design/GUIDE.md first.\n\n${open.map((t) => `- ${t.file}: ${t.meta.title}`).join('\n')}\n`;
    const child = spawn(command, { cwd: root, shell: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, MK_PROMPT: prompt } });
    const run = { id, command, output: '', done: false, code: null, tasks: open.length };
    syncRuns.set(id, run);
    child.stdout.on('data', (d) => { run.output += d; });
    child.stderr.on('data', (d) => { run.output += d; });
    child.on('error', (e) => { run.output += e.message; run.done = true; notify(); });
    child.on('close', (code) => { run.code = code; run.done = true; notify(); });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    return run;
  }

  async function api(req, res, url) {
    const route = url.pathname.replace('/api/', '');
    if (req.method === 'GET') {
      if (route === 'state') return json(res, 200, await state(req));
      if (route === 'node') return json(res, 200, await nodeDetail(url.searchParams.get('id')));
      if (route === 'flag') {
        const p = load();
        const f = p.flags.get(url.searchParams.get('id'));
        if (!f) throw new OpError('no such flag');
        return json(res, 200, flagView(p)(f));
      }
      if (route === 'proposal') {
        const p = load();
        const x = p.proposals.get(url.searchParams.get('id'));
        if (!x) throw new OpError('no such proposal');
        const { section } = x;
        const covered = new Set(Object.keys(x.nodes));
        const uncovered = [...p.nodes.values()].filter((n) => n.meta.status === 'live' && !covered.has(n.id) && (section.applies_to === '*' || (section.applies_to || []).includes(n.meta.kind))).map((n) => n.id);
        return json(res, 200, { id: x.id, meta: x.meta, body: x.body, section, nodes: x.nodes, hash: proposalHash(x), uncovered, gone: [...covered].filter((n) => !p.node(n)) });
      }
      if (route === 'task') {
        const t = load().tasks.get(url.searchParams.get('id'));
        if (!t) throw new OpError('no such task');
        return json(res, 200, { id: t.id, meta: t.meta, body: t.body });
      }
      if (route === 'feed') return json(res, 200, feed());
      if (route === 'diff') return json(res, 200, { diff: diffOf(url.searchParams.get('path'), url.searchParams.get('hash')) });
      if (route === 'unassigned') return json(res, 200, { files: unassigned(load()) });
      if (route === 'sync') return json(res, 200, syncRuns.get(url.searchParams.get('id')) || null);
      if (route === 'code') {
        const item = codeItem(load(), url.searchParams.get('object'));
        if (!item) throw new OpError('That code is no longer there');
        return json(res, 200, item);
      }
      if (route === 'agent') return json(res, 200, chat.state());
      if (route === 'agent/edits') return json(res, 200, { files: chat.changedFiles().length });
      throw new OpError('no such route');
    }

    if (route === 'upload') {
      chat.did(`uploaded ${url.searchParams.get('name')}${url.searchParams.get('node') ? ` to ${url.searchParams.get('node')}` : ''}`);
      const p = load();
      const params = url.searchParams;
      const buffer = await readBody(req);
      if (!buffer.length) throw new OpError('That file is empty');
      const nodeId = params.get('node');
      const n = nodeId ? p.node(nodeId) : null;
      if (nodeId && !n) throw new OpError(`no node called ${nodeId}`);
      const name = path.basename(params.get('name') || 'upload');
      const mode = params.get('class');
      const origin = params.get('origin') || 'unknown';
      if (mode === 'design-only') {
        const rel = addToLibrary(p, n, name, buffer, { origin, note: params.get('note') || undefined });
        if (n) p.store.write(n.file, writeNode(n));
        return json(res, 200, { path: rel });
      }
      if (!n) throw new OpError('Choose a node for this');
      const meta = {};
      if (params.get('width')) meta.width = Number(params.get('width'));
      const done = await fillSlot(p, n, params.get('slot'), { cls: mode, buffer, origin, meta });
      p.store.write(n.file, writeNode(n));
      return json(res, 200, done);
    }

    const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');

    if (route === 'identity') {
      const p = load();
      const session = createFirstOwner(p, body.id, body.name, body.passphrase, unlock);
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, session);
      return json(res, 200, { token, human: session.human, rootKey: load().human(session.human).public_key });
    }
    if (route === 'unlock') {
      const p = load();
      if (!p.human(body.id)) throw new OpError(`${body.id} isn't on this project's roster`);
      const session = { human: body.id, key: unlock(body.id, body.passphrase) };
      const token = crypto.randomBytes(24).toString('hex');
      sessions.set(token, session);
      return json(res, 200, { token, human: body.id });
    }
    if (route === 'lock') {
      sessions.delete(req.headers['x-mk-token']);
      return json(res, 200, {});
    }
    if (route === 'keygen') {
      const publicKey = createIdentity(body.id, body.passphrase);
      return json(res, 200, { publicKey });
    }
    if (route === 'sync') return json(res, 200, runSync(load(), body.node));
    if (route === 'agent/send') return json(res, 200, await chat.send(body.text, body.view));
    if (route === 'agent/preview') return json(res, 200, { text: await chat.describe(body.view) });
    if (route === 'agent/shell') return json(res, 200, chat.setShell(body.on));
    if (route === 'agent/stop') {
      chat.stop();
      return json(res, 200, {});
    }
    if (route === 'agent/clear') {
      chat.clear();
      return json(res, 200, {});
    }
    if (route === 'feed/seen') {
      const file = path.join(keyHome(), 'seen', `${slug(root)}.txt`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${body.head}\n`);
      return json(res, 200, {});
    }
    if (route === 'asset/promote') {
      const p = load();
      const n = p.node(body.node);
      if (!n) throw new OpError(`no node called ${body.node}`);
      const done = await promote(p, n, body.slot, body.path);
      p.store.write(n.file, writeNode(n));
      return json(res, 200, done);
    }
    if (route === 'asset/assign') {
      const p = load();
      const n = p.node(body.node);
      if (!n) throw new OpError(`no node called ${body.node}`);
      if (!p.store.exists(body.path)) throw new OpError(`${body.path} doesn't exist`);
      n.meta.slots ||= {};
      n.meta.slots[body.slot] = { class: 'real', path: body.path, origin: body.origin || 'unknown' };
      p.store.write(n.file, writeNode(n));
      return json(res, 200, {});
    }
    if (route === 'asset/origin') {
      const p = load();
      const n = p.node(body.node);
      if (!n?.meta.slots?.[body.slot]) throw new OpError('no such slot');
      n.meta.slots[body.slot].origin = body.origin;
      p.store.write(n.file, writeNode(n));
      return json(res, 200, {});
    }
    if (route === 'asset/accept-placeholder') {
      const p = load();
      const n = p.node(body.node);
      const held = n?.meta.slots?.[body.slot];
      if (!held) throw new OpError('no such slot');
      n.meta.slots[body.slot] = { class: 'real', path: held.target, origin: body.origin || 'unknown' };
      p.store.write(n.file, writeNode(n));
      return json(res, 200, {});
    }
    if (route === 'asset/redeploy-placeholder') {
      const p = load();
      const n = p.node(body.node);
      const held = n?.meta.slots?.[body.slot];
      if (!held) throw new OpError('no such slot');
      p.store.copy(held.source, held.target);
      return json(res, 200, {});
    }
    if (route === 'human/add') {
      addHuman(load(), sessionOf(req), body);
      return json(res, 200, {});
    }
    if (route === 'human/revoke') {
      revokeHuman(load(), sessionOf(req), body);
      return json(res, 200, {});
    }
    if (route.startsWith('op/')) {
      const name = route.slice(3);
      if (!Object.hasOwn(ops, name)) throw new OpError(`no operation called ${name}`);
      const out = ops[name](load(), sessionOf(req), body) ?? {};
      chat.did(describeOp(name, body));
      return json(res, 200, out);
    }
    throw new OpError('no such route');
  }

  function serveFile(res, abs, { immutable } = {}) {
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'cache-control': immutable ? 'max-age=31536000, immutable' : 'no-store', 'x-content-type-options': 'nosniff' });
    fs.createReadStream(abs).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      // Only this machine's own pages may talk to this. A website open in another tab can't, even
      // by pointing a name of its own at 127.0.0.1.
      const host = (req.headers.host || '').split(':')[0];
      if (!['localhost', '127.0.0.1'].includes(host)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      if (req.method !== 'GET') {
        const origin = req.headers.origin;
        if (!origin || !['localhost', '127.0.0.1'].includes(new URL(origin).hostname)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
      }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write('data: hello\n\n');
        listeners.add(res);
        req.on('close', () => listeners.delete(res));
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        await api(req, res, url);
        return;
      }
      if (url.pathname === '/asset') {
        const store = new Store(root);
        const rel = url.searchParams.get('path');
        // Only assets, never the repo at large.
        const allowed = ['design/assets', ...assetRoots(store)].some((r) => rel === r || rel?.startsWith(`${r}/`));
        if (!allowed) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        serveFile(res, store.abs(rel), { immutable: url.searchParams.has('v') });
        return;
      }
      if (url.pathname.startsWith('/handlers/')) {
        const id = path.basename(url.pathname, '.js');
        const p = load();
        const handlers = await loadHandlers(p);
        const own = handlers.find((h) => h.id === id && h._source);
        if (own) return serveFile(res, p.store.abs(own._source));
        const file = builtInHandlerFile(id);
        if (file) return serveFile(res, fileURLToPath(file));
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const abs = path.resolve(UI, rel);
      if (!abs.startsWith(UI + path.sep)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      serveFile(res, fs.existsSync(abs) ? abs : path.join(UI, 'index.html'));
    } catch (e) {
      log(e);
      json(res, e.code === 'locked' ? 401 : e.code === 'stale' ? 409 : 400, { error: e.message, code: e.code });
    }
  });

  return {
    server,
    listen(port) {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          rescan();
          resolve(server.address().port);
        });
      });
    },
    close() {
      clearTimeout(timer);
      for (const w of watchers.values()) w.close();
      for (const res of listeners) res.end();
      server.close();
    },
  };
}

export async function serve(root, flags = {}) {
  const app = createServer(root, { log: (e) => { if (!(e instanceof OpError)) console.error(e); } });
  const port = await app.listen(Number(flags.port) || 4870);
  const url = `http://localhost:${port}`;
  console.log(`MakeAnything: ${url}`);
  if (!flags['no-open']) {
    const [program, args] = { win32: ['cmd', ['/c', 'start', '', url]], darwin: ['open', [url]] }[process.platform] || ['xdg-open', [url]];
    spawn(program, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  }
  return new Promise(() => {});
}


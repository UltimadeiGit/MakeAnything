// The `mk` command line. Signing has no non-interactive form here: a passphrase is only ever typed
// by a person, at a terminal or in the browser.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Project } from './project.js';
import { check, modeOf, summarise } from './check.js';
import { importFromAdapter } from './adopt.js';
import { Generator, Pause } from './generate.js';
import { AgentCantRun } from './runners.js';
import { newId, slug, syncHash, toYaml, fromYaml, writeDoc, writeNode } from './format.js';
import { review, reviewReport } from './review.js';
import { pack, propose as proposeReview } from './ci.js';
import { hasRed, redCommand } from './red.js';
import { describeAsset } from './assets.js';
import { addHuman, createFirstOwner, ops, revokeHuman } from './ops.js';
import { untrustedCode } from './trust.js';
import { ensureIdentity, hasIdentity, unlock } from './sign.js';
import { isRepo, tryGit } from './git.js';

function parse(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const name = a.slice(2);
      if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) flags[name] = argv[++i];
      else flags[name] = true;
    } else rest.push(a);
  }
  return { flags, rest };
}

const findRoot = (from) => {
  let dir = path.resolve(from);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'design/project.yaml'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(from);
    dir = up;
  }
};

const loadOrFail = (flags) => {
  const p = new Project(flags.root || findRoot(process.cwd()));
  if (!p.exists) throw new Error(`no design/project.yaml in ${p.root}. Run \`mk init\``);
  return p;
};

const list = (v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

function askHidden(question) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('a passphrase has to be typed at a terminal'));
      return;
    }
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl._writeToOutput = (s) => { if (s.includes(question)) process.stdout.write(s); };
    rl.question(question, (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

function template(name) {
  return fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
}

const RED_GUIDE = `
## RED

This project also uses RED, which keeps notes true to the code. The order is design, then code, then notes: a
design change leads to a code change, and RED then flags the notes on that code. Nodes can name notes as
code references, such as \`rules/dngn.gm#item\`, and notes can link to \`[[design/nodes/KIND/ID.md]]\`. A
handler or adapter is code like any other, so it needs notes too.
`;

export function guideText(p) {
  return template('prompts/guide.md').replaceAll('{{name}}', p.config.name).replace('{{red}}', hasRed(p) ? RED_GUIDE : '');
}

const BLOCK_START = '<!-- makeanything:start -->';
const BLOCK_END = '<!-- makeanything:end -->';
const AGENTS_BLOCK = `${BLOCK_START}
## Design: MakeAnything

This game's design is in \`design/\`, as plain files, and a person works on it in a visual editor. Read
\`design/GUIDE.md\` before changing anything there, or code that a node describes. In short: where a kind is
\`design-led\`, **the design is the truth, so change the node first and then the code**; bound text and
human-only sections are signed, so don't edit them; never record whether something is fun. Run \`mk check\`
before you finish.
${BLOCK_END}`;

function init(flags) {
  const root = path.resolve(flags.root || process.cwd());
  const p = new Project(root);
  if (!p.exists) {
    const config = {
      format: 1,
      name: flags.name || path.basename(root),
      assets: { roots: list(flags.assets).length ? list(flags.assets) : ['assets'], ignore: [] },
      sync_command: null,
      review: { runner: 'claude-code' },
    };
    p.store.write('design/project.yaml', toYaml(config));
    p.store.write('design/schema/links.yaml', toYaml({ types: {
      'part-of': { title: 'part of' },
      relates: { title: 'relates to' },
      expresses: { title: 'expresses' },
    } }));
    console.log('wrote design/project.yaml');
  }
  p.load();
  if (hasRed(p) && !p.config.red?.command) {
    const config = fromYaml(p.store.read('design/project.yaml'));
    config.red = { command: redCommand(p) };
    p.store.write('design/project.yaml', toYaml(config));
    p.load();
    console.log(`found RED; it runs as: ${config.red.command}`);
  }
  p.store.write('design/GUIDE.md', guideText(p));

  // The rules an agent reads first, in a block this tool can update and a person can move.
  const agentsFile = 'AGENTS.md';
  const had = p.store.exists(agentsFile) ? p.store.read(agentsFile) : '';
  const re = new RegExp(`${BLOCK_START}[\\s\\S]*?${BLOCK_END}`);
  p.store.write(agentsFile, re.test(had) ? had.replace(re, AGENTS_BLOCK) : `${had.replace(/\s*$/, had ? '\n\n' : '')}${AGENTS_BLOCK}\n`);

  const mk = flags.mk || 'mk';
  if (p.store.exists('.claude') || hasRed(p)) {
    const file = '.claude/settings.json';
    const settings = p.store.exists(file) ? JSON.parse(p.store.read(file)) : {};
    settings.hooks ||= {};
    settings.hooks.Stop ||= [];
    if (!JSON.stringify(settings.hooks.Stop).includes('check --hook')) {
      // It's committed, and not everyone who works here has MakeAnything installed.
      const guarded = mk === 'mk' ? 'if command -v mk >/dev/null 2>&1; then mk check --hook; fi' : `${mk} check --hook`;
      settings.hooks.Stop.push({ hooks: [{ type: 'command', command: guarded, timeout: 120, statusMessage: 'Checking the design' }] });
      p.store.write(file, `${JSON.stringify(settings, null, 2)}\n`);
      console.log('added the stop hook to .claude/settings.json');
    }
  }
  if (isRepo(root)) {
    const hook = tryGit(root, 'rev-parse', '--git-path', 'hooks/pre-commit')?.trim();
    if (hook) {
      const abs = path.resolve(root, hook);
      if (!fs.existsSync(abs)) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, mk === 'mk' ? '#!/bin/sh\nif command -v mk >/dev/null 2>&1; then exec mk check --pre-commit; fi\n' : `#!/bin/sh\nexec ${mk} check --pre-commit\n`, { mode: 0o755 });
        console.log('added a pre-commit hook');
      } else if (!fs.readFileSync(abs, 'utf8').includes('check --pre-commit')) {
        console.log(`${hook} already exists. Add this to it: ${mk} check --pre-commit`);
      }
    }
  }
  if (flags.ci) writeWorkflow(p, flags);
  console.log(`ready. \`mk serve\` opens the editor`);
  return 0;
}

export function writeWorkflow(p, flags = {}) {
  const branch = flags.branch || tryGit(p.root, 'symbolic-ref', '--short', 'HEAD')?.trim() || 'main';
  const red = hasRed(p) ? redCommand(p) : '';
  const text = template('templates/workflow.yml')
    .replaceAll('{{branch}}', branch)
    .replaceAll('{{mk}}', flags.mk && flags.mk !== true ? flags.mk : 'npx --yes github:OWNER/MakeAnything#COMMIT')
    .replaceAll('{{red}}', red || "''")
    .replaceAll('{{submodules}}', p.store.exists('.gitmodules') ? 'true' : 'false')
    .replace('{{red_what}}', red ? 'and the notes ' : '')
    .replace('{{red_all}}', red ? 'both the notes and the flags' : 'the flags')
    .replace('{{red_check_step}}', red ? '      - name: Check the notes\n        run: $RED check\n' : '')
    .replace('{{red_review_step}}', red ? '          # Notes that only moved cost nothing; the rest cost an agent.\n          if ! $RED check; then\n            $RED review --report "$RUNNER_TEMP/review/notes.md" || echo "::warning::Not every note could be settled."\n            if [ -f "$RUNNER_TEMP/review/notes.md" ]; then cat "$RUNNER_TEMP/review/notes.md" >> "$RUNNER_TEMP/review/report.md"; fi\n          fi' : '');
  p.store.write('.github/workflows/makeanything.yml', text);
  console.log('wrote .github/workflows/makeanything.yml');
  if (text.includes('OWNER/MakeAnything')) console.log('  Set MK in it to where MakeAnything is published, at a commit.');
  if (red && p.store.exists('.github/workflows/red.yml')) {
    if (flags['replace-red-workflow']) {
      p.store.remove('.github/workflows/red.yml');
      console.log('removed .github/workflows/red.yml: this workflow runs RED too, so that one pull request holds everything');
    } else console.log('  .github/workflows/red.yml would open a second pull request. Remove it, or use --replace-red-workflow');
  }
}

async function runCheck(flags) {
  const p = loadOrFail(flags);
  // A stop hook shouldn't hold an agent on what only a person can settle.
  const forPeople = new Set(['desync', 'root-unpinned']);
  // Code waiting for a signature is a person's to settle too, but shouldn't get committed meanwhile.
  const forPeopleAtHook = new Set([...forPeople, 'untrusted-code']);
  if (flags.hook) {
    let stdin = '';
    if (!process.stdin.isTTY) try { stdin = fs.readFileSync(0, 'utf8'); } catch { /* nothing was sent */ }
    if (stdin && JSON.parse(stdin).stop_hook_active) return 0;
  }
  let issues = await check(p, { release: !!flags.release, base: typeof flags.base === 'string' && flags.base && !/^0+$/.test(flags.base) ? flags.base : null });
  if (flags['pre-commit'] || flags.hook) {
    // A flag blocks merging, not committing: the commit fixing the code has to be possible.
    issues = issues.map((i) => ((flags.hook ? forPeopleAtHook : forPeople).has(i.code) ? { ...i, severity: 'warning' } : i));
  }
  if (flags.json) {
    console.log(JSON.stringify(issues, null, 1));
    return summarise(issues).errors ? 1 : 0;
  }
  const { errors, warnings } = summarise(issues);
  const out = issues.filter((i) => !(flags.hook && forPeopleAtHook.has(i.code)));
  const text = out.map((i) => `${i.severity === 'error' ? 'error' : 'warn '} ${i.target}  ${i.message}`).join('\n');
  if (flags.hook) {
    if (!errors) return 0;
    console.error(`${text}\n\nFix these before you finish. design/GUIDE.md says how.`);
    return 2;
  }
  if (text) console.log(text);
  console.log(`${p.config.name}: ${p.nodes.size} node(s), ${errors} error(s), ${warnings} warning(s)`);
  return errors ? 1 : 0;
}

function ack(flags, rest) {
  const p = loadOrFail(flags);
  const why = flags.why;
  if (!why || why === true || why.length < 15) throw new Error('--why must say, in a sentence, what you read the node against');
  for (const id of rest) {
    const n = p.node(id);
    if (!n) throw new Error(`no node called ${id}`);
    n.meta.synced = syncHash(n, p.sections);
    p.store.write(n.file, writeNode(n));
    const task = p.tasks.get(`t-sync-${id}`);
    if (task && task.meta.status === 'open') {
      task.meta.status = 'done';
      task.meta.resolution = why;
      p.store.write(task.file, writeDoc(task.meta, task.body));
    }
    console.log(`${id}: synced`);
  }
  return 0;
}

function fix(flags) {
  const p = loadOrFail(flags);
  let changed = 0;
  for (const n of p.nodes.values()) {
    let dirty = false;
    // Where a kind isn't design-led, the code is the truth, so a stamp asserts nothing.
    if (n.meta.status === 'live' && modeOf(p.kinds[n.meta.kind]) !== 'design-led') {
      const now = syncHash(n, p.sections);
      if (n.meta.synced !== now) {
        n.meta.synced = now;
        dirty = true;
      }
    }
    // Follow a renamed real asset: same content as what git had at the old path.
    for (const [slot, held] of Object.entries(n.meta.slots || {})) {
      if (held.class !== 'real' || !held.path || p.store.exists(held.path) || !isRepo(p.root)) continue;
      const blob = tryGit(p.root, 'rev-parse', `HEAD:${held.path}`)?.trim();
      if (!blob) continue;
      for (const root of p.config.assets.roots) {
        const hit = p.store.list(root).find((f) => tryGit(p.root, 'hash-object', f)?.trim() === blob);
        if (hit) {
          console.log(`${n.id}: ${slot} moved to ${hit}`);
          held.path = hit;
          dirty = true;
          break;
        }
      }
    }
    if (dirty) {
      p.store.write(n.file, writeNode(n));
      changed++;
    }
  }
  p.store.write('design/GUIDE.md', guideText(p));
  console.log(`${changed} node(s) updated`);
  return 0;
}

async function show(flags, [id]) {
  const p = loadOrFail(flags);
  const n = p.node(id);
  if (!n) throw new Error(`no node called ${id}`);
  let text = writeNode(n);
  if (flags.pending) {
    for (const proposal of p.proposals.values()) {
      if (proposal.meta.status === 'pending' && id in proposal.nodes) {
        text += `\n<!-- PENDING, not applied: proposal ${proposal.id}, awaiting a person -->\n## ${proposal.section.title} {#${proposal.section.id}}\n${proposal.nodes[id]}\n<!-- end of pending -->\n`;
      }
    }
  }
  console.log(text.trimEnd());
  const flags_ = [...p.flags.values()].filter((f) => f.meta.binding.startsWith(`${id}#`) && f.meta.status !== 'approved');
  for (const f of flags_) console.log(`\nopen flag ${f.id} on ${f.meta.binding}`);
  return 0;
}

function query(flags) {
  const p = loadOrFail(flags);
  let nodes = [...p.nodes.values()];
  if (flags.kind) nodes = nodes.filter((n) => n.meta.kind === flags.kind);
  if (flags.status) nodes = nodes.filter((n) => n.meta.status === flags.status);
  if (flags.missing) nodes = nodes.filter((n) => !n.sections.some((s) => s.id === flags.missing));
  if (flags.has) nodes = nodes.filter((n) => n.sections.some((s) => s.id === flags.has));
  if (flags.json) console.log(JSON.stringify(nodes.map((n) => ({ ...n.meta, sections: n.sections.map((s) => s.id) })), null, 1));
  else for (const n of nodes) console.log(`${n.id}\t${n.meta.kind}\t${n.meta.status}\t${n.meta.title || ''}`);
  return 0;
}

function task(flags, [verb, id]) {
  const p = loadOrFail(flags);
  if (verb === 'add') {
    const type = flags.type || 'decision';
    const tid = newId('t', (x) => p.tasks.has(x));
    const suggested = type === 'bind-suggestion' || type === 'bound-edit';
    const meta = {
      id: tid, title: flags.title || (type === 'bound-edit' ? `Change the promise on ${flags.node}` : type === 'bind-suggestion' ? `Bind a passage on ${flags.node}` : tid),
      type, assignee: flags.assignee || (type === 'code' ? 'agent' : 'humans'), about: list(flags.about).concat(flags.node ? [flags.node] : []),
      status: 'open', created_by: flags.by || 'agent', created_at: new Date().toISOString(),
      ...(suggested ? { node: flags.node, section: flags.section, text: flags.text, binding: flags.binding, new_text: flags['new-text'] } : {}),
    };
    Object.keys(meta).forEach((k) => meta[k] === undefined && delete meta[k]);
    p.store.write(p.p(`tasks/${tid}.md`), writeDoc(meta, flags.body || ''));
    console.log(tid);
    return 0;
  }
  if (verb === 'list') {
    for (const t of p.tasks.values()) if (!flags.open || t.meta.status === 'open') console.log(`${t.id}\t${t.meta.type}\t${t.meta.assignee}\t${t.meta.status}\t${t.meta.title}`);
    return 0;
  }
  if (verb === 'done') {
    const t = p.tasks.get(id);
    if (!t) throw new Error(`no task called ${id}`);
    if (t.meta.type === 'feel-check') throw new Error('only a person can close a feel check, in the Mailbox');
    t.meta.status = 'done';
    if (flags.why) t.meta.resolution = flags.why;
    p.store.write(t.file, writeDoc(t.meta, t.body));
    return 0;
  }
  throw new Error('mk task add | list | done');
}

function propose(flags, [file]) {
  const p = loadOrFail(flags);
  if (!file) throw new Error('mk propose FILE.yaml');
  const data = fromYaml(fs.readFileSync(file, 'utf8'));
  const section = data.section || {};
  if (!section.id) section.id = slug(section.title || '');
  if (!section.id) throw new Error('the section needs a title');
  if (section.writers === 'human') throw new Error('agents can\'t propose human-only sections');
  section.format ||= 'text';
  section.writers ||= 'any';
  if (p.sections[section.id]) throw new Error(`the section ${section.id} already exists`);
  for (const id of Object.keys(data.nodes || {})) if (!p.node(id)) throw new Error(`no node called ${id}`);
  const id = newId('p', (x) => p.proposals.has(x));
  const dir = p.p(`proposals/${id}`);
  p.store.write(`${dir}/proposal.md`, writeDoc({ id, title: data.title || `New section: ${section.title}`, status: 'pending', created_by: flags.by || 'agent', created_at: new Date().toISOString() }, data.why || ''));
  p.store.write(`${dir}/section.yaml`, toYaml(section));
  for (const [nid, text] of Object.entries(data.nodes || {})) p.store.write(`${dir}/nodes/${nid}.md`, `${String(text).trim()}\n`);
  console.log(id);
  return 0;
}

async function runReview(flags) {
  const p = loadOrFail(flags);
  const result = await review(p, {
    base: typeof flags.base === 'string' ? flags.base : null, head: flags.head, all: !!flags.all, branch: flags.branch, runner: flags.runner,
    command: flags.command, model: flags.model, dryRun: !!flags['dry-run'], run: flags.run, say: (s) => console.error(s),
  });
  if (flags['dry-run'] && result.prompt) console.log(result.prompt);
  const report = reviewReport(p, result);
  if (typeof flags.report === 'string') fs.writeFileSync(flags.report, `${report}\n`);
  if (!flags['dry-run']) console.log(report);
  if (!result.judged) return 2;
  return result.flags.length ? 1 : 0;
}

async function adopt(flags, [kindId]) {
  const { made } = await importFromAdapter(loadOrFail(flags), kindId);
  console.log(`${made.length} node(s) imported into ${kindId}`);
  return 0;
}

// A single readable document, from nodes of a kind.
function doc(flags) {
  const p = loadOrFail(flags);
  const kinds = list(flags.kind);
  const nodes = [...p.nodes.values()].filter((n) => !kinds.length || kinds.includes(n.meta.kind));
  const out = [`# ${p.config.name}: the design`, '', 'Generated from design/ by `mk doc`. Change the nodes, not this.', ''];
  for (const n of nodes) {
    out.push(`## ${n.meta.title || n.id}`, '');
    for (const s of n.sections) out.push(`### ${s.title}`, '', s.body.replace(/<\/?bound[^>]*>/g, ''), '');
  }
  const text = `${out.join('\n').trimEnd()}\n`;
  if (typeof flags.out === 'string') fs.writeFileSync(flags.out, text);
  else console.log(text.trimEnd());
  return 0;
}

async function human(flags, [verb, id]) {
  const p = loadOrFail(flags);
  if (verb === 'create') {
    if (!id) throw new Error('mk human create ID');
    const existing = hasIdentity(id);
    const passphrase = await askHidden(existing ? `Using the key for ${id} on this machine. Its passphrase: ` : 'Choose a passphrase: ');
    if (p.humans.length) {
      const publicKey = ensureIdentity(id, passphrase);
      console.log(`Your key is ${existing ? 'ready' : 'made'}. Send this to an owner, who runs: mk human add ${id} --public-key FILE\n\n${publicKey}`);
    } else {
      createFirstOwner(p, id, flags.name, passphrase, unlock);
      const key = p.load().human(id).public_key;
      console.log(`You're the first owner of ${p.config.name}. Set this as MAKEANYTHING_ROOT_KEY in CI:\n\n${key}`);
    }
    return 0;
  }
  const signer = flags.as;
  if (verb === 'add' || verb === 'revoke') {
    if (!signer || signer === true) throw new Error('--as YOUR_ID is needed');
    const session = { human: signer, key: unlock(signer, await askHidden(`Passphrase for ${signer}: `)) };
    if (verb === 'add') addHuman(p, session, { id, name: flags.name, role: flags.role, publicKey: fs.readFileSync(flags['public-key'], 'utf8') });
    else revokeHuman(p, session, { id });
    console.log(`${verb === 'add' ? 'added' : 'revoked'} ${id}`);
    return 0;
  }
  for (const h of p.humans) console.log(`${h.id}\t${h.role}\t${h.revoked_at ? `revoked ${h.revoked_at}` : 'active'}`);
  return 0;
}

// Signing from a terminal, after reading what's printed. It asks for a passphrase, so it can't be scripted.
async function trust(flags) {
  const p = loadOrFail(flags);
  const waiting = untrustedCode(p);
  if (!waiting.length) {
    console.log('Nothing is waiting to be trusted.');
    return 0;
  }
  for (const item of waiting) console.log(`--- ${item.label}\n${item.why}\n\n${item.text}\n`);
  if (!flags.as || flags.as === true) throw new Error('Read the above, then run this again with --as YOUR_ID');
  const session = { human: flags.as, key: unlock(flags.as, await askHidden(`Passphrase for ${flags.as}: `)) };
  for (const item of waiting) ops.trustCode(p, session, { object: item.object, hash: item.hash });
  console.log(`Signed ${waiting.length} item(s).`);
  return 0;
}

function askVisible(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

async function generate(flags, [where]) {
  const root = path.resolve(flags.root || where || process.cwd());
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const gen = new Generator(root, {
    runner: flags.runner, command: flags.command, model: flags.model, allowRun: !!flags['allow-run'], dryRun: !!flags['dry-run'],
    force: !!flags.force, allowDirty: !!flags['allow-dirty'], approve: !!flags.approve, as: flags.as,
    ask: interactive ? askVisible : null, askSecret: interactive ? askHidden : null,
  });
  try {
    gen.preflight();
    // Set up after checking, so that these are in the diff too, and not counted as what was there.
    if (!flags['dry-run'] && !new Project(root).exists) {
      const status = init({ root, name: flags.name, assets: flags.assets, mk: flags.mk });
      if (status) return status;
    }
    return await gen.run();
  } catch (e) {
    if (e instanceof Pause) {
      console.log(`\n${e.message}`);
      return 2;
    }
    if (e instanceof AgentCantRun) {
      console.error(`\nThe agent couldn't run, so this stopped. Running again carries on from here.\n${e.message}`);
      return 1;
    }
    throw e;
  }
}

async function ci(flags, [verb, file]) {
  const p = loadOrFail(flags);
  if (verb === 'pack') return pack(p, file) ? 0 : 1;
  if (verb === 'propose') {
    const body = typeof flags.body === 'string' && fs.existsSync(flags.body) ? fs.readFileSync(flags.body, 'utf8') : '';
    const intro = 'The code changed, and an agent reviewed the design and notes against it. It read the code but couldn\'t run it, and wasn\'t there when it was written: **check the reasons before merging**. Merging adds flags to the Mailbox, where only a person can clear them.';
    const done = proposeReview(p, { patch: file, onto: flags.onto, body: `${intro}\n\n${body}` });
    console.log(`${done.updated ? 'updated' : 'opened'} a pull request from ${done.from}`);
    return 0;
  }
  if (verb === 'workflow') {
    writeWorkflow(p, flags);
    return 0;
  }
  throw new Error('mk ci pack FILE | propose FILE --onto BRANCH | workflow');
}

const HELP = `mk: MakeAnything

  init [--name N] [--assets a,b] [--ci] [--mk CMD]   set up design/ in this repo
  serve [--port N] [--no-open]                       the editor
  check [--release] [--base REF] [--json] [--hook] [--pre-commit]
  fix                                                stamp, follow renamed assets, refresh the guide
  ack NODE --why TEXT                                you reviewed the code against this node
  review [--base REF] [--head REF] [--all] [--runner R] [--command C] [--model M] [--report F] [--dry-run]
  show NODE [--pending]       query [--kind K] [--status S] [--missing S] [--has S] [--json]
  task add|list|done ...      propose FILE.yaml       describe PATH       guide
  adopt KIND                  import nodes from an adapter, while a kind is adopting
  generate [PATH] [--runner R] [--command C] [--model M] [--allow-run] [--dry-run] [--approve] [--force] [--as ID]
                              set MakeAnything up for a game: an agent plans, you approve, it writes drafts
  doc [--kind a,b] [--out F]  one readable document from nodes
  human create|add|revoke|list ...
  trust [--as ID]             read project code and commands, and sign them so that they can run
  ci pack FILE | propose FILE --onto BRANCH | workflow [--mk CMD] [--replace-red-workflow]
`;

export async function main(argv) {
  const [command, ...more] = argv;
  const { flags, rest } = parse(more);
  switch (command) {
    case 'init': return init(flags);
    case 'serve': {
      const { serve } = await import('../server/index.js');
      return serve(loadOrFail(flags).root, flags);
    }
    case 'check': return runCheck(flags);
    case 'fix': return fix(flags);
    case 'ack': return ack(flags, rest);
    case 'review': return runReview(flags);
    case 'show': return show(flags, rest);
    case 'query': return query(flags);
    case 'task': return task(flags, rest);
    case 'propose': return propose(flags, rest);
    case 'describe': {
      console.log(JSON.stringify(await describeAsset(loadOrFail(flags), rest[0]), null, 1));
      return 0;
    }
    case 'guide': {
      console.log(guideText(loadOrFail(flags)));
      return 0;
    }
    case 'adopt': return adopt(flags, rest);
    case 'generate': return generate(flags, rest);
    case 'doc': return doc(flags);
    case 'human': return human(flags, rest);
    case 'trust': return trust(flags);
    case 'ci': return ci(flags, rest);
    default:
      console.log(HELP);
      return command && command !== 'help' ? 1 : 0;
  }
}


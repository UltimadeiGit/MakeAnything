// `mk generate`: sets MakeAnything up for a game that has none, stage by stage:
//
//   plan      an agent surveys the game and proposes kinds and sections
//   review    a person reads the plan, and approves it or sends it back
//   schema    the plan is written out, by this code
//   adapters  an agent writes an adapter; a person signs it; this code imports from it
//   nodes     an agent writes the nodes that no adapter can read
//   links     an agent links them
//   assets    files are matched to slots, by this code
//   finish    what's left for people goes in the Mailbox
//
// Everything an agent writes is checked here, and sent back with the problems. What it shouldn't have
// touched is put back. Progress is in .mk-gen, so a run that stops carries on when started again. It never
// binds, signs, makes anything live or makes a kind design-led: those are a person's decisions, and
// nodes that break those rules are refused, whatever the agent does.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Project } from './project.js';
import { fromYaml, parseNode, sha, toYaml, writeDoc, writeNode, newId, FORMATS } from './format.js';
import { check, loadAdapters } from './check.js';
import { importFromAdapter } from './adopt.js';
import { ops } from './ops.js';
import { unlock, localIdentities } from './sign.js';
import { codeObject, codeItem, codeTrusted } from './trust.js';
import { hasRed, runRed, targetProblem } from './red.js';
import { isRepo, refExists, tryGit } from './git.js';
import { runWriter } from './runners.js';

const WORK = '.mk-gen';
const PLAN = `${WORK}/plan.yaml`;
const ATTEMPTS = 3;
const MAX_KINDS = 8;
const LISTED_FILES = 1200;
const ID = /^[a-z0-9][a-z0-9-]*$/;

// A stop that isn't a failure: something a person has to do first.
export class Pause extends Error {}

const promptFile = (name) => fs.readFileSync(new URL(`../prompts/generate/${name}.md`, import.meta.url), 'utf8');
const fill = (text, vars) => text.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? '');

export function checkPlan(plan, p) {
  const errors = [];
  const add = (s) => errors.push(s);
  if (!plan || typeof plan !== 'object') return ['The plan is empty'];
  if (!plan.summary) add('summary is missing');
  const kinds = plan.kinds || [];
  const sections = plan.sections || [];
  if (!kinds.length) add('There are no kinds');
  if (kinds.length > MAX_KINDS) add(`There are ${kinds.length} kinds, and the most is ${MAX_KINDS}. Merge some`);
  const kindIds = new Set();
  for (const k of kinds) {
    if (!ID.test(k.id || '')) add(`The kind id "${k.id}" should be lower-case, with hyphens`);
    if (kindIds.has(k.id)) add(`The kind ${k.id} is there twice`);
    kindIds.add(k.id);
    if (!k.title) add(`The kind ${k.id} has no title`);
    if ('mode' in k) add(`The kind ${k.id} sets a mode. Only a person can, so remove it`);
    if (!['adapter', 'files'].includes(k.source)) add(`The kind ${k.id} needs a source of adapter or files`);
    if (k.source === 'adapter' && !ID.test(k.adapter || '')) add(`The kind ${k.id} needs an adapter name, lower-case with hyphens`);
    if (!k.sources?.length) add(`The kind ${k.id} lists no sources`);
    for (const f of k.sources || []) if (!p.store.exists(f)) add(`The kind ${k.id} lists ${f}, which doesn't exist`);
    for (const [name, slot] of Object.entries(k.slots || {})) {
      if (!slot?.path?.includes('{id}')) add(`The slot ${name} on ${k.id} needs a path with {id} in it`);
      else if (slot.path.startsWith('design/') || path.isAbsolute(slot.path) || slot.path.includes('..')) add(`The slot ${name} on ${k.id} has to be a game path inside the repository`);
    }
    if (!sections.some((s) => s.applies_to === '*' || (s.applies_to || []).includes(k.id))) add(`No section applies to the kind ${k.id}`);
  }
  const seen = new Set();
  for (const s of sections) {
    if (!ID.test(s.id || '')) add(`The section id "${s.id}" should be lower-case, with hyphens`);
    if (seen.has(s.id)) add(`The section ${s.id} is there twice`);
    seen.add(s.id);
    if (!s.title) add(`The section ${s.id} has no title`);
    if (!FORMATS.includes(s.format)) add(`The section ${s.id} has the format ${s.format}, which should be one of ${FORMATS.join(', ')}`);
    if (s.writers === 'human') add(`The section ${s.id} is only for people. List it under human_sections instead`);
    else if (!['any', 'agent'].includes(s.writers)) add(`The section ${s.id} needs writers of any or agent`);
    for (const k of [...(s.applies_to === '*' ? [] : s.applies_to || []), ...(s.required_for || [])]) if (!kindIds.has(k) && !p.kinds[k]) add(`The section ${s.id} names a kind that isn't in the plan: ${k}`);
    if (s.format === 'fields' && !s.fields?.length) add(`The section ${s.id} has no fields`);
    for (const f of s.fields || []) {
      if (!f.name) add(`A field on ${s.id} has no name`);
      if (f.bound) add(`The field ${f.name} on ${s.id} sets bound. Only a person can, so use suggest_bound`);
    }
  }
  if (plan.sprite_manifest && !p.store.exists(plan.sprite_manifest)) add(`sprite_manifest names ${plan.sprite_manifest}, which doesn't exist`);
  return errors;
}

// Whether a node an agent wrote keeps to the rules. Returns problems.
export function nodeProblems(p, rel, { kind, linksAllowed = false, allIds } = {}) {
  const out = [];
  const add = (s) => out.push(`${rel}: ${s}`);
  let node;
  try {
    node = parseNode(p.store.read(rel));
  } catch (e) {
    return [`${rel}: can't be read: ${e.message}`];
  }
  const { meta } = node;
  const name = path.posix.basename(rel, '.md');
  if (meta.id !== name) add(`its id is ${meta.id}, and has to be the same as the file's name, ${name}`);
  if (!ID.test(name)) add('its name should be lower-case, with hyphens');
  if (!meta.title) add('it has no title');
  if (meta.status !== 'draft') add(`its status is ${meta.status}. It has to be draft: a person decides what goes live`);
  if (kind && meta.kind !== kind) add(`its kind is ${meta.kind}, and this task is for ${kind}`);
  if (!p.kinds[meta.kind]) add(`there's no kind called ${meta.kind}`);
  for (const key of ['locked', 'synced', 'watch']) if (key in meta) add(`it sets ${key}, which it mustn't`);
  if (!linksAllowed && meta.links?.length) add('it has links. Those come in a later task');
  for (const ref of meta.code || []) {
    const problem = targetProblem(p, ref);
    if (problem) add(problem);
  }
  for (const [slot, held] of Object.entries(meta.slots || {})) {
    if (held.none) continue;
    if (held.class !== 'real') add(`its ${slot} slot has the class ${held.class}. Only real assets can be imported`);
    if (!held.path || !p.store.exists(held.path)) add(`its ${slot} slot points at ${held.path}, which doesn't exist`);
    if (held.origin !== 'unknown') add(`its ${slot} slot says the origin is ${held.origin}. Leave it as unknown for a person to set`);
  }
  const present = new Set();
  for (const s of node.sections) {
    present.add(s.id);
    const schema = p.sections[s.id];
    if (!schema) add(`there's no section called ${s.id}`);
    else {
      if (schema.writers === 'human') add(`${s.id} is only for people`);
      if (schema.applies_to !== '*' && !(schema.applies_to || []).includes(meta.kind)) add(`${s.id} doesn't apply to ${meta.kind}`);
    }
    if (/<bound\b/.test(s.body)) add(`${s.id} has a <bound> tag. Only a person can bind`);
  }
  for (const s of Object.values(p.sections)) if ((s.required_for || []).includes(meta.kind) && !present.has(s.id)) add(`it's missing the required section ${s.id}`);
  for (const link of meta.links || []) {
    if (!allIds?.has(link.to)) add(`it links to ${link.to}, which doesn't exist`);
    if (!p.linkTypes[link.type]) add(`it uses the link type ${link.type}, which isn't in the schema`);
  }
  return out;
}

function partOfCycle(p) {
  const parent = new Map();
  for (const n of p.nodes.values()) {
    const up = (n.meta.links || []).filter((l) => l.type === 'part-of');
    if (up.length > 1) return `${n.id} has ${up.length} parents`;
    if (up[0]) parent.set(n.id, up[0].to);
  }
  for (const start of parent.keys()) {
    const seen = new Set([start]);
    for (let at = parent.get(start); at; at = parent.get(at)) {
      if (seen.has(at)) return `${start} ends up inside itself`;
      seen.add(at);
    }
  }
  return null;
}

// Everything but links, so that a task that only links can't rewrite what was written.
function withoutLinks(text) {
  const node = parseNode(text);
  const { links, ...meta } = node.meta;
  return writeNode({ ...node, meta });
}

export class Generator {
  constructor(root, opts = {}) {
    this.root = path.resolve(root);
    this.opts = opts;
    this.say = opts.say || ((s) => console.log(s));
    this.work = path.join(this.root, WORK);
    this.stateFile = path.join(this.work, 'state.json');
    this.state = !opts.force && fs.existsSync(this.stateFile) ? JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) : { tasks: {}, made: [] };
    this.session = null;
  }

  p() { return new Project(this.root); }

  started() {
    return fs.existsSync(this.stateFile);
  }

  // Before anything is written, so that `git diff` will show exactly what this did, and what an agent
  // shouldn't have changed can be put back.
  preflight() {
    if (!isRepo(this.root)) throw new Pause('This has to be a git repository, so that everything this does can be reviewed and undone. Run: git init');
    if (!refExists(this.root, 'HEAD')) throw new Pause('Make a first commit, so that everything this does can be reviewed and undone.');
    if (this.started() && !this.opts.force) return;
    const dirty = (tryGit(this.root, 'status', '--porcelain') || '').trim();
    if (dirty && !this.opts.allowDirty) throw new Pause(`Commit or stash what you have first, so that the diff shows only this, or use --allow-dirty:\n${dirty.split('\n').slice(0, 8).join('\n')}`);
  }

  setup() {
    fs.mkdirSync(path.join(this.work, 'logs'), { recursive: true });
    fs.mkdirSync(path.join(this.work, 'prompts'), { recursive: true });
    fs.writeFileSync(path.join(this.work, '.gitignore'), '*\n');
    if (this.opts.force) {
      fs.rmSync(path.join(this.root, PLAN), { force: true });
      this.save();
    }
  }

  save() {
    fs.mkdirSync(this.work, { recursive: true });
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 1));
  }

  agentOptions() {
    const config = this.p().config.agent || {};
    return {
      runner: this.opts.runner || config.runner || 'claude-code',
      model: this.opts.model || config.model,
      command: this.opts.command,
      allowRun: !!this.opts.allowRun,
    };
  }

  // --- one task: run it, check it, send it back --------------------------------------------------

  files() {
    const out = tryGit(this.root, 'ls-files', '--cached', '--others', '--exclude-standard') || '';
    const map = new Map();
    for (const f of out.split('\n').filter(Boolean)) {
      const stat = fs.statSync(path.join(this.root, f), { throwIfNoEntry: false });
      if (stat?.isFile()) map.set(f, `${stat.size}:${stat.mtimeMs}`);
    }
    return map;
  }

  // Text of what's allowed to change, so that a task that fails can be undone.
  keep(allowed) {
    const out = new Map();
    for (const f of this.files().keys()) if (allowed(f)) out.set(f, fs.readFileSync(path.join(this.root, f)));
    return out;
  }

  putBack(kept, allowed) {
    for (const f of this.files().keys()) if (allowed(f) && !kept.has(f)) fs.rmSync(path.join(this.root, f));
    for (const [f, data] of kept) {
      fs.mkdirSync(path.dirname(path.join(this.root, f)), { recursive: true });
      fs.writeFileSync(path.join(this.root, f), data);
    }
  }

  // Whatever else the agent changed goes back as it was.
  restoreStrays(before, allowed) {
    const strays = [];
    const after = this.files();
    for (const f of new Set([...before.keys(), ...after.keys()])) {
      if (allowed(f) || before.get(f) === after.get(f)) continue;
      strays.push(f);
      if (!before.has(f)) fs.rmSync(path.join(this.root, f));
      else if (tryGit(this.root, 'checkout', 'HEAD', '--', f) === null) this.say(`  WARNING: couldn't put ${f} back, as it isn't in git. Check it yourself`);
    }
    return strays;
  }

  log(key, text) {
    fs.mkdirSync(path.join(this.work, 'logs'), { recursive: true });
    fs.appendFileSync(path.join(this.work, 'logs', `${key.replace(/[^\w-]/g, '_')}.md`), `${text}\n\n---\n\n`);
  }

  common() {
    const { allowRun } = this.opts;
    return fill(promptFile('common'), { shell: allowRun ? 'You may run commands to check things, but change nothing outside this task\'s files while doing so.' : 'You can\'t run commands here. Check by reading.' });
  }

  async task(key, { prompt, allowed, validate }) {
    if (this.state.tasks[key]?.ok && !this.opts.redo?.has(key)) {
      this.say(`  ${key}: already done`);
      return true;
    }
    let feedback = this.state.tasks[key]?.feedback || '';
    const build = (fb) => `${this.common()}\n\n${fill(prompt, { feedback: fb ? `## What was wrong last time\n\n${fb}\n\nFix these, and leave what was right.` : '' })}`;
    if (this.opts.dryRun) {
      const file = path.join(this.work, 'prompts', `${key.replace(/[^\w-]/g, '_')}.md`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, build(feedback));
      this.say(`  ${key}: prompt written to ${path.relative(this.root, file)}`);
      return false;
    }
    const kept = this.keep(allowed);
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const before = this.files();
      this.say(`  ${key}: with the agent${attempt > 1 ? `, attempt ${attempt}` : ''}…`);
      const text = await runWriter(build(feedback), { ...this.agentOptions(), cwd: this.root });
      this.log(key, text);
      const strays = this.restoreStrays(before, allowed);
      const errors = strays.map((f) => `You changed ${f}, which this task doesn't allow. It has been put back.`);
      errors.push(...await validate());
      if (!errors.length) {
        this.state.tasks[key] = { ok: true };
        this.save();
        return true;
      }
      feedback = errors.map((e) => `- ${e}`).join('\n');
      this.say(`  ${key}: ${errors.length} problem(s). ${errors[0]}`);
    }
    this.putBack(kept, allowed);
    this.state.tasks[key] = { ok: false, feedback };
    this.save();
    this.say(`  ${key}: gave up, and undid it. Run again to retry. The problems are in ${WORK}/state.json`);
    return false;
  }

  // --- plan and review ---------------------------------------------------------------------------

  listing() {
    const all = (tryGit(this.root, 'ls-files', '--cached', '--others', '--exclude-standard') || '').split('\n').filter((f) => f && !f.startsWith('design/'));
    if (all.length <= LISTED_FILES) return all.join('\n');
    // Too many to list: folders with a great many files are cut short.
    const counts = new Map();
    for (const f of all) {
      const dir = path.posix.dirname(f);
      counts.set(dir, [...(counts.get(dir) || []), f]);
    }
    const lines = [];
    for (const [dir, files] of [...counts].sort()) {
      if (files.length > 12) lines.push(`${dir}/* (${files.length} files, such as ${files.slice(0, 3).map((f) => path.posix.basename(f)).join(', ')})`);
      else lines.push(...files);
    }
    return lines.slice(0, LISTED_FILES).join('\n');
  }

  plan() {
    const p = this.p();
    if (!this.opts.force && fs.existsSync(path.join(this.root, PLAN)) && !this.replanWith && this.state.tasks.plan?.ok) return this.loadPlan();
    const existing = Object.keys(p.kinds).length
      ? `This project has a schema already. Reuse it where it fits, by naming the same ids. Kinds: ${Object.keys(p.kinds).join(', ')}. Sections: ${Object.keys(p.sections).join(', ')}. It has ${p.nodes.size} nodes, which won't be touched.`
      : '';
    const red = hasRed(p) ? 'This game has RED notes: `.red` files beside its code, which explain it. `red/concepts.red`, and the notes on its main files, are a quick way in. They describe how the code works, not what the game should be.' : '';
    if (this.replanWith) {
      this.state.tasks.plan = { ok: false, feedback: `A person read the plan and said:\n\n${this.replanWith}` };
      this.replanWith = null;
    }
    return this.task('plan', {
      prompt: fill(promptFile('plan'), { files: this.listing(), red, existing, maxKinds: String(MAX_KINDS), planFile: PLAN, feedback: '{{feedback}}' }),
      allowed: () => false,
      validate: () => {
        if (!fs.existsSync(path.join(this.root, PLAN))) return [`${PLAN} wasn't written`];
        try {
          return checkPlan(fromYaml(fs.readFileSync(path.join(this.root, PLAN), 'utf8')), this.p());
        } catch (e) {
          return [`${PLAN} can't be read: ${e.message}`];
        }
      },
    });
  }

  loadPlan() {
    const file = path.join(this.root, PLAN);
    if (!fs.existsSync(file)) return false;
    const text = fs.readFileSync(file, 'utf8');
    this.planText = text;
    this.planData = fromYaml(text);
    return true;
  }

  describePlan() {
    const { summary, kinds, sections, human_sections: human, questions } = this.planData;
    const lines = ['', summary, '', 'Kinds:'];
    for (const k of kinds) lines.push(`  ${k.title} (${k.id}): about ${k.expected ?? '?'}, ${k.source === 'adapter' ? `read by an adapter from ${k.sources.join(', ')}` : `written up from ${k.sources.join(', ')}`}`, `    ${k.why || ''}`, ...Object.entries(k.slots || {}).map(([n, s]) => `    slot ${n}: ${s.path}${s.optional ? ' (optional)' : ''}`));
    lines.push('', 'Sections:');
    for (const s of sections) lines.push(`  ${s.title} (${s.id}): ${s.format}, written by ${s.writers}, on ${s.applies_to === '*' ? 'every kind' : (s.applies_to || []).join(', ')}${s.required_for?.length ? `, required on ${s.required_for.join(', ')}` : ''}`);
    if (human?.length) lines.push('', 'Only people can add these, so they\'d go in your Mailbox:', ...human.map((s) => `  ${s.title}: ${s.why || ''}`));
    if (questions?.length) lines.push('', 'Questions for you:', ...questions.map((q) => `  - ${q}`));
    return lines.join('\n');
  }

  // A person reads it first. Nothing in the design has been written yet.
  async review() {
    const hash = sha(this.planText);
    if (this.state.approved === hash) return;
    const problems = checkPlan(this.planData, this.p());
    if (problems.length) throw new Pause(`${PLAN} has problems, perhaps from an edit:\n${problems.map((e) => `  - ${e}`).join('\n')}`);
    this.say(this.describePlan());
    const { ask, approve } = this.opts;
    if (approve) {
      this.state.approved = hash;
      this.save();
      return;
    }
    if (!ask) throw new Pause(`\nRead the plan above, or ${PLAN}, which you can edit. When you're happy: mk generate --approve`);
    const answer = (await ask(`\nApprove this plan? [y]es, [e]dit ${PLAN} yourself and run again, or type what to change: `)).trim();
    if (/^y(es)?$/i.test(answer)) {
      this.state.approved = hash;
      this.save();
      return;
    }
    if (!answer || /^(e|edit|n|no)$/i.test(answer)) throw new Pause(`Stopped. Edit ${PLAN} if you like, and run mk generate again.`);
    this.replanWith = answer;
    this.state.tasks.plan = { ok: false };
    await this.plan();
    if (!this.state.tasks.plan?.ok) throw new Pause('The plan couldn\'t be redone. Run again to retry.');
    this.loadPlan();
    await this.review();
  }

  // --- the schema, by this code ------------------------------------------------------------------

  schema() {
    const { kinds, sections, link_types: types, sprite_manifest: manifest } = this.planData;
    const p = this.p();
    const w = (rel, value) => { if (!p.store.exists(rel)) p.store.write(rel, toYaml(value)); };
    for (const k of kinds) {
      // Its adapter is named once that works (nameAdapter), so that the design is valid whenever this stops.
      w(p.p(`schema/kinds/${k.id}.yaml`), { id: k.id, title: k.title, slots: k.slots || {} });
    }
    for (const { ...s } of sections) {
      s.fields = (s.fields || []).map(({ bound, ...f }) => f);
      if (!s.fields.length) delete s.fields;
      w(p.p(`schema/sections/${s.id}.yaml`), s);
    }
    if (types && Object.keys(types).length) {
      const file = p.p('schema/links.yaml');
      const held = p.store.exists(file) ? fromYaml(p.store.read(file)) || {} : {};
      p.store.write(file, toYaml({ types: { ...held.types, ...types } }));
    }
    if (manifest) {
      const file = p.p('project.yaml');
      const config = fromYaml(p.store.read(file));
      if (!config.handlers?.['sprite-strip']) {
        config.handlers = { ...config.handlers, 'sprite-strip': { manifest } };
        p.store.write(file, toYaml(config));
      }
    }
    this.state.tasks.schema = { ok: true };
    this.save();
  }

  // --- adapters ----------------------------------------------------------------------------------

  // Signing one happens here if someone's at a terminal, and otherwise waits for them.
  async trustAdapter(file) {
    const p = this.p();
    if (codeTrusted(p, file) && p.humans.length) return;
    if (!p.humans.length) throw new Pause(`${file} is ready, and needs a person's signature to run. You have no key on this project yet. Run: mk human create YOUR_ID\nThen run mk generate again.`);
    const item = codeItem(p, codeObject(file));
    const { ask, askSecret } = this.opts;
    if (!ask || !askSecret) throw new Pause(`${file} is ready, and needs a person's signature to run. Read it, then run: mk trust --as YOUR_ID\nOr sign it in the Mailbox. Then run mk generate again.`);
    this.say(`\n--- ${file}\n${item.why}\n\n${item.text}\n---`);
    const answer = (await ask('Have you read this? Trust it and let it run? [y/n] ')).trim();
    if (!/^y(es)?$/i.test(answer)) throw new Pause(`Not signed. Change ${file} or ask for another attempt, and run mk generate again.`);
    if (!this.session) {
      const mine = p.humans.filter((h) => localIdentities().includes(h.id) && !h.revoked_at);
      const id = this.opts.as || (mine.length === 1 ? mine[0].id : null);
      if (!id) throw new Pause('Say who you are with --as YOUR_ID, and run mk generate again.');
      this.session = { human: id, key: unlock(id, await askSecret(`Passphrase for ${id}: `)) };
    }
    ops.trustCode(this.p(), this.session, { object: item.object, hash: item.hash });
  }

  // Only after a person has signed it does it run at all.
  async tryAdapter(kind) {
    const p = this.p();
    const adapter = (await loadAdapters(p))[kind.adapter];
    if (!adapter) return [`design/adapters/${kind.adapter}.mjs couldn't be loaded`];
    const errors = [];
    for (const fn of ['list', 'read']) if (typeof adapter[fn] !== 'function') errors.push(`The default export has no ${fn}()`);
    if (errors.length) return errors;
    const context = { store: p.store, config: p.config, kind: kind.id };
    let items;
    try {
      items = adapter.list(context);
      adapter.read(context);
    } catch (e) {
      return [`It threw an error when it ran: ${e.message}`];
    }
    if (!Array.isArray(items) || !items.length) return ['list() found nothing'];
    const seen = new Set();
    for (const item of items) {
      if (!ID.test(item.id || '')) errors.push(`The id "${item.id}" should be lower-case, with hyphens`);
      if (seen.has(item.id)) errors.push(`The id ${item.id} is there twice`);
      seen.add(item.id);
      for (const ref of item.code || []) {
        const problem = targetProblem(p, ref);
        if (problem) errors.push(`${item.id}: ${problem}`);
      }
      for (const [slot, held] of Object.entries(item.slots || {})) {
        if (!held.none && (!held.path || !p.store.exists(held.path))) errors.push(`${item.id}: its ${slot} slot points at ${held.path}, which doesn't exist`);
        if (!held.none && (held.class !== 'real' || held.origin !== 'unknown')) errors.push(`${item.id}: its ${slot} slot must be class real with origin unknown`);
      }
    }
    return errors.slice(0, 15);
  }

  nameAdapter(kind) {
    const p = this.p();
    const file = p.kinds[kind.id]._file;
    const { id, title, ...rest } = fromYaml(p.store.read(file));
    if (!rest.adapter) p.store.write(file, toYaml({ id, title, adapter: kind.adapter, ...rest }));
  }

  async adapter(kind) {
    const p = this.p();
    const file = `design/adapters/${kind.adapter}.mjs`;
    const note = `${file}.red`;
    const red = hasRed(p);
    const applies = Object.values(p.sections).filter((s) => s.applies_to === '*' || (s.applies_to || []).includes(kind.id));
    const key = `adapter:${kind.id}`;
    const allowed = (f) => f === file || (red && f === note);
    const prompt = fill(promptFile('adapter'), {
      kind: kind.id, title: kind.title, why: kind.why || '', sources: kind.sources.join(', '), file,
      redFile: red ? `, except for its notes in \`${note}\`` : '',
      sections: applies.filter((s) => s.format !== 'fields').map((s) => s.id).join(', ') || 'none',
      fields: applies.flatMap((s) => s.fields || []).map((f) => f.name).join(', ') || 'none',
      canRun: this.opts.allowRun ? ' unless you use your shell' : '',
      redNote: red ? `This game uses RED, so write \`${note}\` too: a \`## file\` note with \`at: file\`, \`kind: overview\`, saying what it reads and why, with a \`[[link]]\` to a note on the data it reads.` : '',
      feedback: '{{feedback}}',
    });
    const validate = () => {
      if (!fs.existsSync(path.join(this.root, file))) return [`${file} wasn't written`];
      const errors = [];
      const syntax = spawnSync(process.execPath, ['--check', path.join(this.root, file)], { encoding: 'utf8' });
      if (syntax.status) errors.push(`It doesn't parse: ${syntax.stderr.trim().split('\n').slice(0, 5).join(' ')}`);
      const text = fs.readFileSync(path.join(this.root, file), 'utf8');
      if (!/export\s+default/.test(text)) errors.push('It has no default export');
      if (/^\s*import\b|\brequire\s*\(|\bimport\s*\(|child_process|\bfetch\s*\(|\bprocess\./m.test(text)) errors.push('It has to read only through store: no imports, process or network');
      if (red && !fs.existsSync(path.join(this.root, note))) errors.push(`${note} wasn't written`);
      return errors;
    };

    // Each round ends with a person signing and it running, because it can't be tried before that.
    for (let round = 1; round <= ATTEMPTS; round++) {
      const done = await this.task(key, { prompt, allowed, validate });
      if (!done) return false;
      await this.trustAdapter(file);
      this.p();
      const problems = await this.tryAdapter(kind);
      if (!problems.length) {
        this.nameAdapter(kind);
        const { made } = await importFromAdapter(this.p(), kind.id, { status: 'draft' });
        this.state.made.push(...made);
        this.state.tasks[key] = { ok: true, imported: true };
        this.save();
        this.say(`  ${key}: ${made.length} node(s) imported`);
        return true;
      }
      this.say(`  ${key}: signed, but it didn't work. ${problems[0]}`);
      this.state.tasks[key] = { ok: false, feedback: problems.map((e) => `- ${e}`).join('\n') };
      this.save();
    }
    this.say(`  ${key}: gave up. Run again to retry.`);
    return false;
  }

  // --- nodes and links ---------------------------------------------------------------------------

  async nodes(kind) {
    const p = this.p();
    const folder = `design/nodes/${kind.id}/`;
    const mine = new Set(this.state.made);
    // Whatever was here before this run is treated like any other file the agent mustn't touch.
    const theirs = new Set(p.nodesOfKind(kind.id).filter((n) => !mine.has(n.id)).map((n) => n.file));
    const allowed = (f) => f.startsWith(folder) && f.endsWith('.md') && !theirs.has(f);
    const applies = Object.values(p.sections).filter((s) => s.applies_to === '*' || (s.applies_to || []).includes(kind.id));
    const before = new Set(p.nodes.keys());
    const kept = this.keep(allowed);
    const key = `nodes:${kind.id}`;
    const others = [...p.nodes.values()].slice(0, 200).map((n) => n.id).join(', ') || 'none';
    const red = hasRed(p);
    const done = await this.task(key, {
      prompt: fill(promptFile('nodes'), {
        kind: kind.id, title: kind.title, why: kind.why || '', sources: kind.sources.join(', '), expected: String(kind.expected ?? '?'),
        sections: applies.map((s) => `${s.id} ("${s.title}", ${s.format}${(s.required_for || []).includes(kind.id) ? ', required' : ''}${s.fields ? `, fields: ${s.fields.map((f) => f.name).join(', ')}` : ''})`).join('; '),
        redCode: red ? ', or RED notes such as `rules/x.gm#note`' : '', existing: others, feedback: '{{feedback}}',
      }),
      allowed,
      validate: () => {
        const now = this.p();
        const errors = [...now.errors.map((e) => `${e.file}: ${e.message}`)];
        const changed = [...this.files().keys()].filter((f) => allowed(f) && (!kept.has(f) || !kept.get(f).equals(fs.readFileSync(path.join(this.root, f)))));
        if (!changed.length) errors.push(`No nodes were written in ${folder}`);
        for (const f of changed) errors.push(...nodeProblems(now, f, { kind: kind.id }));
        return errors.slice(0, 25);
      },
    });
    if (done && !this.opts.dryRun) {
      const now = this.p();
      const added = [...now.nodes.values()].filter((n) => n.meta.kind === kind.id && !before.has(n.id)).map((n) => n.id);
      if (added.length) {
        this.state.made.push(...added);
        this.save();
        this.say(`  ${key}: ${added.length} node(s) written`);
      }
    }
    return done;
  }

  async links() {
    const p = this.p();
    const made = new Set(this.state.made);
    if (!made.size || !Object.keys(p.linkTypes).length) return true;
    const madeNodes = [...p.nodes.values()].filter((n) => made.has(n.id));
    const allowed = (f) => madeNodes.some((n) => n.file === f);
    const before = new Map(madeNodes.map((n) => [n.file, withoutLinks(p.store.read(n.file))]));
    const others = [...p.nodes.values()].filter((n) => !made.has(n.id)).slice(0, 100).map((n) => n.id).join(', ') || 'none';
    return this.task('links', {
      prompt: fill(promptFile('links'), {
        nodes: madeNodes.map((n) => `- \`${n.id}\` (${n.meta.kind}): ${n.meta.title}, in \`${n.file}\``).join('\n'),
        types: Object.entries(p.linkTypes).map(([k, v]) => `${k} (${v.title || k})`).join(', '), existing: others, feedback: '{{feedback}}',
      }),
      allowed,
      validate: () => {
        const now = this.p();
        const ids = new Set(now.nodes.keys());
        const errors = [...now.errors.map((e) => `${e.file}: ${e.message}`)];
        for (const [file, text] of before) {
          if (!now.store.exists(file)) {
            errors.push(`${file} is gone`);
            continue;
          }
          if (withoutLinks(now.store.read(file)) !== text) errors.push(`${file}: you changed more than its links`);
          errors.push(...nodeProblems(now, file, { linksAllowed: true, allIds: ids }));
        }
        const loop = partOfCycle(now);
        if (loop) errors.push(loop);
        return errors.slice(0, 25);
      },
    });
  }

  // --- assets, and what's left for people --------------------------------------------------------

  assets() {
    const p = this.p();
    const made = new Set(this.state.made);
    let matched = 0;
    for (const n of p.nodes.values()) {
      if (!made.has(n.id)) continue;
      let dirty = false;
      for (const [slot, rule] of Object.entries(p.kinds[n.meta.kind]?.slots || {})) {
        if (n.meta.slots?.[slot] || !rule.path) continue;
        const target = rule.path.replace('{id}', n.id);
        if (!p.store.exists(target)) continue;
        n.meta.slots ||= {};
        n.meta.slots[slot] = { class: 'real', path: target, origin: 'unknown' };
        dirty = true;
        matched++;
      }
      if (dirty) p.store.write(n.file, writeNode(n));
    }
    this.say(`  ${matched} asset(s) matched to nodes. Their origins are unknown until you set them.`);
  }

  fileTasks() {
    if (this.state.tasks.filed?.ok) return;
    const p = this.p();
    const { human_sections: human, questions, sections } = this.planData;
    const task = (title, body, about = []) => {
      const id = newId('t', (x) => p.tasks.has(x) || p.store.exists(p.p(`tasks/${x}.md`)));
      p.store.write(p.p(`tasks/${id}.md`), writeDoc({ id, title, type: 'decision', assignee: 'humans', about, status: 'open', created_by: 'mk generate', created_at: new Date().toISOString() }, body));
    };
    for (const q of questions || []) task(q, 'Asked by `mk generate` while planning this game\'s design.');
    for (const s of human || []) task(`Add a "${s.title}" section?`, `${s.why || ''}\n\nOnly people can write it, so only a person can create it: in Schema, choose New section, and "People only". It would go on: ${(s.applies_to || []).join(', ')}.`);
    const candidates = (sections || []).flatMap((s) => (s.fields || []).filter((f) => f.suggest_bound).map((f) => `${s.title}: ${f.name}`));
    if (candidates.length) task('Bind any of these fields to the code?', `These could be compared with the code on every check:\n\n${candidates.map((c) => `- ${c}`).join('\n')}\n\nOpen the section in Schema, tick "bound", and save, which signs it. Nothing's compared until then.`);
    task(`Review what mk generate made: ${this.state.made.length} draft node(s)`, 'Everything is a draft, so nothing has to match the code yet. Read through it in the Gallery and the Graph. When a kind is right, make its nodes live, and switch the kind to design-led in Schema, which is signed.\n\nIf a document such as a design doc has now become nodes, you may want to retire it.');
    this.state.tasks.filed = { ok: true };
    this.save();
  }

  async report(unfinished = []) {
    const p = this.p();
    const issues = await check(p);
    const errors = issues.filter((i) => i.severity === 'error');
    const failed = [...new Set([...unfinished, ...Object.entries(this.state.tasks).filter(([, t]) => !t.ok).map(([k]) => k)])];
    let red = null;
    if (hasRed(p)) {
      const out = runRed(p, 'fix');
      red = out.ok ? 'RED has stamped the new notes.' : `RED's fix didn't finish: ${(out.output || '').trim().slice(-200)}`;
    }
    const lines = [
      '', `${this.state.made.length} draft node(s) in ${Object.keys(p.kinds).length} kind(s). Nothing is committed, live, bound or signed beyond what you signed here.`,
      ...(failed.length ? [`These didn't finish, and running again will retry them: ${failed.join(', ')}`] : []),
      ...(errors.length ? [`mk check reports ${errors.length} error(s). The first: ${errors[0].target}: ${errors[0].message}`] : ['mk check is clean.']),
      ...(red ? [red] : []),
      '', 'Next:', '  git status && git diff', '  mk serve    # your Mailbox has what\'s left',
    ];
    fs.mkdirSync(this.work, { recursive: true });
    fs.writeFileSync(path.join(this.work, 'report.md'), `${lines.join('\n')}\n`);
    this.say(lines.join('\n'));
    return failed.length ? 1 : 0;
  }

  // --- the whole thing ---------------------------------------------------------------------------

  async run() {
    this.setup();
    const { runner } = this.agentOptions();
    this.say(`mk generate in ${this.root}, with ${runner}${this.opts.allowRun ? ', allowed to run commands' : ''}`);
    this.say('\n== plan');
    const planned = await this.plan();
    if (this.opts.dryRun && !this.state.approved) {
      this.say('(dry run: the later stages need an approved plan, so stop here)');
      return 0;
    }
    if (!planned && !this.loadPlan()) {
      this.say('There\'s no plan yet. Run again to retry.');
      return 1;
    }
    this.loadPlan();
    this.say('\n== review');
    await this.review();
    this.say('\n== schema');
    this.schema();
    this.p();
    const kinds = this.planData.kinds;
    const adapted = kinds.filter((k) => k.source === 'adapter');
    if (adapted.length) this.say('\n== adapters');
    for (const k of adapted) {
      if (!this.state.tasks[`adapter:${k.id}`]?.imported) {
        if (!this.opts.dryRun && !this.p().humans.length) throw new Pause(`An adapter will need your signature before it can run. You have no key on this project yet. Run: mk human create YOUR_ID\nThen run mk generate again.`);
        await this.adapter(k);
      }
    }
    const written = kinds.filter((k) => k.source === 'files');
    if (written.length) this.say('\n== nodes');
    for (const k of written) await this.nodes(k);
    if (this.opts.dryRun) {
      this.say('\n== links\n  (dry run: links need the nodes to exist)');
      return 0;
    }
    // Links and the Mailbox are about the whole result, so they wait until there is one.
    const unfinished = () => [...adapted.map((k) => `adapter:${k.id}`).filter((t) => !this.state.tasks[t]?.imported), ...written.map((k) => `nodes:${k.id}`).filter((t) => !this.state.tasks[t]?.ok)];
    if (!unfinished().length) {
      this.say('\n== links');
      await this.links();
      this.say('\n== assets');
      this.assets();
      if (this.state.tasks.links?.ok || !this.state.made.length || !Object.keys(this.p().linkTypes).length) this.fileTasks();
    }
    return this.report(unfinished());
  }
}


// `mk check`: everything that can be verified without an agent or a key. It runs on every commit,
// in agents' stop hooks and in CI.
import { pathToFileURL } from 'node:url';
import { boundIn, entryHash, fieldsOf, hashText, logEntries, syncHash, fromYaml, FORMATS, WRITERS } from './format.js';
import { proposalHash, contractHash } from './project.js';
import { rosterProblems, sameKey, sealIsValid, signerValidAt } from './sign.js';
import { slotProblems } from './assets.js';
import { handlerContext, handlerFor, loadHandlers } from './handlers.js';
import { targetProblem } from './red.js';
import { isRepo, listAt, refExists, showFile } from './git.js';
import { codeTrusted, untrustedCode } from './trust.js';
import { TIMELINE, timelineProblems } from './timeline.js';

export async function loadAdapters(p) {
  const out = {};
  for (const f of p.store.list(p.p('adapters'))) {
    if (!/\.m?js$/.test(f) || !codeTrusted(p, f)) continue;
    const name = f.split('/').pop().replace(/\.m?js$/, '');
    out[name] = (await import(`${pathToFileURL(p.store.abs(f))}?v=${p.store.stat(f).mtimeMs}`)).default;
  }
  return out;
}

// What the code says, as { nodeId: { field: { value, from } } }, for every kind with an adapter, or `only` one.
// With `onError`, a kind that can't be read is reported to it, and the rest are still read.
export async function boundValues(p, { only = null, onError = null } = {}) {
  const adapters = await loadAdapters(p);
  const out = {};
  for (const kind of Object.values(p.kinds)) {
    if (!kind.adapter || (only && kind.id !== only)) continue;
    try {
      const adapter = adapters[kind.adapter];
      if (!adapter) {
        // One waiting for a signature is reported as that. Only a missing one is a problem here.
        if (p.store.list(p.p('adapters')).some((f) => f.split('/').pop().replace(/\.m?js$/, '') === kind.adapter)) continue;
        throw new Error(`${kind.id} uses an adapter called ${kind.adapter}, which isn't in design/adapters`);
      }
      Object.assign(out, adapter.read({ store: p.store, config: p.config, kind: kind.id }));
    } catch (e) {
      if (!onError) throw e;
      onError(e);
    }
  }
  return out;
}

const same = (a, b) => String(a ?? '') === String(b ?? '');

export const modeOf = (kind) => kind?.mode || 'adopting';

export async function check(p, { release = false, base = null } = {}) {
  const issues = [];
  const add = (severity, code, target, message) => issues.push({ severity, code, target, message });
  const error = (code, target, message) => add('error', code, target, message);
  const warn = (code, target, message) => add('warning', code, target, message);

  for (const e of p.errors) error('parse', e.file, e.message);

  // Who may sign.
  for (const problem of rosterProblems(p.humans)) error('roster', 'design/humans', problem);
  if (p.humans.length && !process.env.MAKEANYTHING_ROOT_KEY) warn('root-unpinned', 'design/humans', 'the first owner\'s key isn\'t pinned in MAKEANYTHING_ROOT_KEY. Set it as a CI variable');

  const sealState = (object) => {
    const seal = p.sealOf(object);
    if (!seal) return { seal: null };
    const who = p.human(seal.signer);
    if (!sealIsValid(seal, who?.public_key)) return { seal, bad: `its signature doesn't verify` };
    if (!signerValidAt(who, seal.at)) return { seal, bad: `${seal.signer}'s key was revoked before it was signed` };
    return { seal };
  };
  // Whether a human vouches for this exact content.
  const vouched = (object, hash, target, what) => {
    const { seal, bad } = sealState(object);
    if (bad) return error('signature', target, `${what}: ${bad}`);
    if (!seal || seal.revoked) return error('unsigned', target, `${what} has no human signature`);
    if (seal.hash !== hash) return error('signature', target, `${what} has changed since ${seal.signer} signed it`);
    return true;
  };

  // Every signature, including those on things that no longer exist.
  for (const object of p.seals.keys()) {
    const { bad, seal } = sealState(object);
    if (bad) error('signature', seal._file, `${object}: ${bad}`);
  }

  // Project code, and commands in the config, which run with a person's powers.
  for (const item of untrustedCode(p)) error('untrusted-code', item.file, `${item.label} hasn't been signed by a person, so it won't run. ${item.why}`);

  // The schema.
  for (const section of Object.values(p.sections)) {
    const target = section._file;
    if (section.format && !FORMATS.includes(section.format)) error('schema', target, `unknown format ${section.format}`);
    if (section.writers && !WRITERS.includes(section.writers)) error('schema', target, `unknown writers ${section.writers}`);
    const guarded = section.writers === 'human' || (section.fields || []).some((f) => f.bound) || p.sealOf(`schema:${section.id}/contract`);
    if (guarded) vouched(`schema:${section.id}/contract`, contractHash(section), target, `who may write ${section.id}, and its bound fields,`);
    for (const kind of [...(section.applies_to === '*' ? [] : section.applies_to || []), ...(section.required_for || [])]) {
      if (!p.kinds[kind]) warn('schema', target, `applies to a kind that doesn't exist: ${kind}`);
    }
  }
  for (const object of p.seals.keys()) {
    const match = object.match(/^schema:([\w-]+)\/contract$/);
    if (match && !p.sections[match[1]] && !p.sealOf(object).revoked) error('unsigned', `design/schema/sections/${match[1]}.yaml`, `the section ${match[1]} was signed for, and is gone`);
    const kindMatch = object.match(/^kind:([\w-]+)\/mode$/);
    if (kindMatch && !p.kinds[kindMatch[1]]) error('unsigned', `design/schema/kinds/${kindMatch[1]}.yaml`, `the kind ${kindMatch[1]} was signed for, and is gone`);
  }
  for (const kind of Object.values(p.kinds)) {
    const mode = modeOf(kind);
    const sealed = p.sealOf(`kind:${kind.id}/mode`);
    if (mode === 'design-led' || sealed) vouched(`kind:${kind.id}/mode`, hashText(mode), kind._file, `${kind.id}'s mode`);
  }

  // Code values, once per run.
  let values = {};
  try {
    values = await boundValues(p, { onError: (e) => error('adapter', 'design/adapters', e.message) });
  } catch (e) {
    error('adapter', 'design/adapters', e.message);
  }

  const handlers = await loadHandlers(p);
  const context = handlerContext(p);

  const nodeSeals = new Set();
  for (const node of p.nodes.values()) {
    const target = node.file;
    const kind = p.kinds[node.meta.kind];
    if (!kind) error('schema', target, `unknown kind ${node.meta.kind}`);
    const mode = modeOf(kind);
    const strict = node.meta.status === 'live' && mode === 'design-led';
    if (!['draft', 'live', 'deprecated'].includes(node.meta.status)) error('schema', target, `status must be draft, live or deprecated, not ${node.meta.status}`);

    for (const link of node.meta.links || []) {
      if (!p.node(link.to)) error('link', target, `links to ${link.to}, which doesn't exist`);
      if (Object.keys(p.linkTypes).length && !p.linkTypes[link.type]) error('link', target, `unknown link type ${link.type}`);
    }
    for (const ref of node.meta.code || []) {
      const problem = targetProblem(p, ref);
      if (problem) error('code-ref', target, problem);
    }

    const present = new Set(node.sections.map((s) => s.id));
    for (const section of Object.values(p.sections)) {
      if ((section.required_for || []).includes(node.meta.kind) && !present.has(section.id) && node.meta.status !== 'deprecated') {
        error('section-missing', target, `${section.id} is required for every ${node.meta.kind}`);
      }
    }

    for (const section of node.sections) {
      const schema = p.sections[section.id];
      if (!schema) {
        warn('orphan', target, `the section ${section.id} isn't in the schema any more. Its content is kept`);
      } else if (schema.applies_to !== '*' && !(schema.applies_to || []).includes(node.meta.kind)) {
        warn('orphan', target, `the section ${section.id} doesn't apply to ${node.meta.kind} any more. Its content is kept`);
      }
      if (schema?.writers === 'human') {
        if (schema.format === 'log') {
          for (const entry of logEntries(section.body)) {
            if (!entry.id) {
              error('unsigned', target, `an entry in ${section.id} has no id and no human signature: "${entry.title}"`);
              continue;
            }
            const object = `node:${node.id}/entry:${section.id}:${entry.id}`;
            nodeSeals.add(object);
            vouched(object, entryHash(entry), target, `the entry "${entry.title}" in ${section.id}`);
          }
        } else {
          const object = `node:${node.id}/section:${section.id}`;
          nodeSeals.add(object);
          vouched(object, hashText(section.body), target, `the human-only section ${section.id}`);
        }
      }
      for (const b of boundIn(section.body)) {
        const object = `node:${node.id}/bind:${b.id}`;
        nodeSeals.add(object);
        vouched(object, hashText(b.text), target, `the bound passage "${b.text.slice(0, 50)}"`);
      }
      // Code against the design.
      for (const field of schema?.fields || []) {
        if (!field.bound) continue;
        const held = fieldsOf(section.body)[field.name];
        const real = values[node.id]?.[field.name];
        if (!real) continue;
        if (!same(held, real.value)) {
          const say = `${field.name} is ${JSON.stringify(held)} in the design and ${JSON.stringify(real.value)} in ${real.from}`;
          if (strict) error('bound-field', target, say);
          else if (node.meta.status === 'live') warn('bound-field', target, say);
        }
      }
    }

    // Nothing that was signed for may quietly disappear.
    for (const object of p.seals.keys()) {
      if (!object.startsWith(`node:${node.id}/`) || nodeSeals.has(object) || p.sealOf(object).revoked) continue;
      if (/\/lock:/.test(object)) continue;
      error('unsigned', target, `${object} was signed for, and is gone from the node`);
    }

    // Locks.
    for (const lock of node.meta.locked || []) {
      const section = lock === '*' ? null : node.sections.find((s) => s.id === lock);
      const text = lock === '*' ? node.sections.map((s) => `${s.id}\n${s.body}`).join('\n') : section?.body;
      vouched(`node:${node.id}/lock:${lock}`, hashText(text), target, lock === '*' ? 'this locked node' : `the locked section ${lock}`);
    }
    for (const object of p.seals.keys()) {
      const match = object.match(new RegExp(`^node:${node.id}/lock:(.+)$`));
      if (match && !p.sealOf(object).revoked && !(node.meta.locked || []).includes(match[1])) error('unsigned', target, `the lock on ${match[1]} was removed without a signature`);
    }

    // Sync with the code.
    if (node.meta.status === 'live' && kind) {
      const now = syncHash(node, p.sections);
      if (node.meta.synced !== now) {
        if (strict) error('needs-sync', target, `${node.id} changed and the code hasn't been reviewed against it. \`mk ack ${node.id} --why "..."\` once it has`);
        else if (mode === 'design-led') warn('needs-sync', target, `${node.id} needs sync`);
      }
    }

    // Assets.
    for (const problem of slotProblems(p, node)) {
      const severe = ['asset-missing', 'origin'].includes(problem.code);
      (severe ? error : warn)(problem.code, target, problem.message);
    }
    for (const [slot, held] of Object.entries(node.meta.slots || {})) {
      if (held.none) continue;
      const rel = held.class === 'placeholder' ? held.target : held.path;
      if (rel && p.store.exists(rel)) {
        const asset = { path: rel, class: held.class };
        for (const problem of handlerFor(handlers, asset, context)?.validate?.(asset, slot, context) || []) error('asset', target, problem);
      }
      if (release && held.class === 'placeholder') error('release', target, `${slot} is still a placeholder`);
      if (release && held.origin === 'ai') error('release', target, `${slot} is AI art`);
    }
  }

  // Signed objects on nodes that are gone.
  for (const object of p.seals.keys()) {
    const match = object.match(/^node:([\w-]+)\//);
    if (match && !p.node(match[1]) && !p.sealOf(object).revoked) error('unsigned', `design/seals/node/${match[1]}.yaml`, `${match[1]} was signed for, and is gone`);
  }

  // Flags. Only a human approval removes one.
  for (const flag of p.flags.values()) {
    const { status, binding } = flag.meta;
    if (status === 'approved') {
      const object = `flag:${flag.id}`;
      vouched(object, flagHash(flag), flag.file, `the approval of ${flag.id}`);
    } else {
      error('desync', flag.file, `${binding}: a code change may have broken this passage. It needs a human's approval in the Mailbox (${status})`);
      if (!p.binding(binding)) warn('desync', flag.file, `${binding} no longer exists`);
    }
  }
  for (const object of p.seals.keys()) {
    const match = object.match(/^flag:(.+)$/);
    if (match && !p.flags.has(match[1])) error('unsigned', `design/flags/${match[1]}.md`, `the approved flag ${match[1]} is gone`);
  }

  // Proposals.
  for (const proposal of p.proposals.values()) {
    if (proposal.section?.writers === 'human') error('proposal', proposal.dir, 'agents can\'t propose human-only sections');
    if (proposal.meta.status === 'approved') vouched(`proposal:${proposal.id}`, proposalHash(proposal), proposal.dir, `the approval of ${proposal.id}`);
  }

  // Tasks.
  for (const task of p.tasks.values()) {
    for (const id of task.meta.about || []) if (!p.node(id)) warn('task', task.file, `is about ${id}, which doesn't exist`);
    if (task.meta.type === 'feel-check' && task.meta.status === 'done') {
      vouched(`task:${task.id}`, hashText(`${task.body}\n${task.meta.verdict || ''}`), task.file, `closing the feel check ${task.id}`);
    }
  }

  // The plan.
  for (const problem of timelineProblems(p.store, (id) => !!p.node(id))) add(problem.severity, 'timeline', TIMELINE, problem.message);

  // Signatures only ever get added, so removing one has to show against what was committed.
  appendOnly(p, base, error);

  return issues;
}

export function flagHash(flag) {
  return hashText(`${flag.meta.binding}\n${flag.meta.diff_hash}\n${flag.meta.outcome || ''}`);
}

function appendOnly(p, base, error) {
  if (!isRepo(p.root)) return;
  const ref = base || 'HEAD';
  if (!refExists(p.root, ref)) return;
  for (const file of listAt(p.root, ref, p.p('seals'))) {
    const old = fromYaml(showFile(p.root, ref, file) || '') || [];
    const now = p.store.exists(file) ? fromYaml(p.store.read(file)) || [] : [];
    const sigs = new Set(now.map((s) => s.sig));
    for (const seal of old) if (!sigs.has(seal.sig)) error('unsigned', file, `${seal.object}: a signature from ${seal.signer} was removed`);
  }
  for (const file of listAt(p.root, ref, p.p('humans'))) {
    const old = fromYaml(showFile(p.root, ref, file) || '') || {};
    if (!p.store.exists(file)) {
      error('roster', file, `${old.id} was removed from the roster. Revoke a key instead`);
      continue;
    }
    const now = fromYaml(p.store.read(file)) || {};
    if (old.added_by === old.id && !sameKey(now.public_key, old.public_key)) error('roster', file, 'the first owner\'s key was replaced');
  }
}

export function summarise(issues) {
  const errors = issues.filter((i) => i.severity === 'error').length;
  return { errors, warnings: issues.length - errors };
}

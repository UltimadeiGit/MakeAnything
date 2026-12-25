// Every change the UI can make. Anything a signature covers needs an unlocked session, which only
// exists in the server's memory after a person typed their passphrase.
import { boundIn, clean, entryHash, hashText, logEntries, newId, slug, syncHash, toYaml, writeDoc, writeFields, writeNode, fromYaml, FORMATS, WRITERS } from './format.js';
import { contractHash, proposalHash } from './project.js';
import { ensureIdentity, makeSeal, signRosterEntry, signerValidAt } from './sign.js';
import { modeOf, flagHash } from './check.js';
import { codeItem } from './trust.js';

export class OpError extends Error {
  constructor(message, code = 'bad-request') {
    super(message);
    this.code = code;
  }
}

function needKey(session) {
  if (!session?.key) throw new OpError('Unlock your key first', 'locked');
  return session;
}

function node(p, id) {
  const n = p.node(id);
  if (!n) throw new OpError(`no node called ${id}`);
  return n;
}

const save = (p, n) => p.store.write(n.file, writeNode(n));

// Seals are only ever appended.
export function addSeal(p, session, object, hash, opts) {
  needKey(session);
  const who = p.human(session.human);
  if (!who) throw new OpError(`${session.human} isn't on this project's roster`);
  if (!signerValidAt(who, new Date())) throw new OpError(`${session.human}'s key has been revoked`);
  const seal = makeSeal(session, object, hash, opts);
  const file = p.sealFile(object);
  const list = p.store.exists(file) ? fromYaml(p.store.read(file)) || [] : [];
  list.push(seal);
  p.store.write(file, toYaml(list));
  if (!p.seals.has(object)) p.seals.set(object, []);
  p.seals.get(object).push({ ...seal, _file: file });
  return seal;
}

const activeSeal = (p, object) => {
  const s = p.sealOf(object);
  return s && !s.revoked ? s : null;
};

// A change to a live node on a design-led kind asks an agent to bring the code in line.
export function ensureSyncTask(p, n, why) {
  if (n.meta.status !== 'live' || modeOf(p.kinds[n.meta.kind]) !== 'design-led') return null;
  if (n.meta.synced === syncHash(n, p.sections)) return null;
  const id = `t-sync-${n.id}`;
  const task = p.tasks.get(id);
  if (task && task.meta.status === 'open') return id;
  writeTask(p, { id, type: 'code', assignee: 'agent', created_by: 'makeanything', about: [n.id], status: 'open', title: `Bring the code in line with ${n.meta.title || n.id}` },
    `${why || 'The design changed.'} Read the node, change the code to match it, then run \`mk ack ${n.id} --why "..."\`.`);
  return id;
}

function writeTask(p, meta, body) {
  const file = p.p(`tasks/${meta.id}.md`);
  p.store.write(file, writeDoc(meta, body));
  p.tasks.set(meta.id, { id: meta.id, meta, body, file });
}

function sealSectionContent(p, session, n, sectionId, body) {
  addSeal(p, session, `node:${n.id}/section:${sectionId}`, hashText(body));
}

// Signs each bound passage that's new or changed, and revokes those that went away.
function sealBindings(p, session, n, before, after) {
  const old = new Map(boundIn(before).map((b) => [b.id, b.text]));
  const now = new Map(boundIn(after).map((b) => [b.id, b.text]));
  const changed = [...now].some(([id, text]) => old.get(id) !== text) || [...old.keys()].some((id) => !now.has(id));
  if (!changed) return false;
  needKey(session);
  for (const [id, text] of now) if (old.get(id) !== text) addSeal(p, session, `node:${n.id}/bind:${id}`, hashText(text));
  for (const [id, text] of old) if (!now.has(id)) addSeal(p, session, `node:${n.id}/bind:${id}`, hashText(text), { revoked: true });
  return true;
}

function resealLocks(p, session, n) {
  for (const lock of n.meta.locked || []) {
    const text = lock === '*' ? n.sections.map((s) => `${s.id}\n${s.body}`).join('\n') : n.sections.find((s) => s.id === lock)?.body;
    const seal = activeSeal(p, `node:${n.id}/lock:${lock}`);
    if (seal && seal.hash !== hashText(text)) addSeal(p, needKey(session), `node:${n.id}/lock:${lock}`, hashText(text));
  }
}

export const ops = {
  createNode(p, session, { kind, title, id, status = 'draft' }) {
    if (!p.kinds[kind]) throw new OpError(`no kind called ${kind}`);
    const nid = id || slug(title);
    if (!nid) throw new OpError('a node needs a title');
    if (p.node(nid)) throw new OpError(`${nid} already exists`);
    const n = { meta: { id: nid, kind, title, status }, preamble: '', sections: [], id: nid, file: p.p(`nodes/${kind}/${nid}.md`) };
    for (const s of Object.values(p.sections)) if ((s.required_for || []).includes(kind)) n.sections.push({ id: s.id, title: s.title, body: blankBody(s) });
    save(p, n);
    return { id: nid };
  },

  updateNode(p, session, { id, title, status, links, code }) {
    const n = node(p, id);
    if (title !== undefined) n.meta.title = title;
    if (status !== undefined) {
      if (status === 'live' && n.meta.status !== 'live' && modeOf(p.kinds[n.meta.kind]) !== 'design-led') n.meta.synced = syncHash(n, p.sections);
      n.meta.status = status;
    }
    if (links !== undefined) n.meta.links = links;
    if (code !== undefined) n.meta.code = code;
    save(p, n);
    ensureSyncTask(p, n, 'This node went live.');
    return { id };
  },

  // Replaces a section's text. The signatures that cover it are redone, so a person's edit to
  // bound or human-only text needs their key, and an agent's can't pass as one.
  setSection(p, session, { id, section, body, base }) {
    const n = node(p, id);
    const s = n.sections.find((x) => x.id === section);
    if (!s) throw new OpError(`${id} has no section ${section}`);
    // With an agent editing the same files, don't let a save overwrite what someone else just wrote.
    if (base !== undefined && clean(base) !== s.body) throw new OpError(`"${s.title}" changed while you were editing it. Your text is still here: copy it, then cancel to see the new version`, 'stale');
    const schema = p.sections[section];
    const text = clean(body);
    if (schema?.writers === 'agent') throw new OpError(`${schema.title} is written by agents`);
    if (schema?.writers === 'human') {
      needKey(session);
      if (schema.format !== 'log') sealSectionContent(p, session, n, section, text);
    }
    const before = s.body;
    sealBindings(p, session, n, before, text);
    s.body = text;
    resealLocks(p, session, n);
    save(p, n);
    ensureSyncTask(p, n, `"${s.title}" changed.`);
    return { id };
  },

  setFields(p, session, { id, section, fields }) {
    return ops.setSection(p, session, { id, section, body: writeFields(fields) });
  },

  addSection(p, session, { id, section }) {
    const n = node(p, id);
    const schema = p.sections[section];
    if (!schema) throw new OpError(`no section called ${section}`);
    if (n.sections.some((s) => s.id === section)) throw new OpError(`${id} already has ${schema.title}`);
    if (schema.applies_to !== '*' && !(schema.applies_to || []).includes(n.meta.kind)) throw new OpError(`${schema.title} isn't enabled for ${n.meta.kind}`);
    const body = blankBody(schema);
    n.sections.push({ id: section, title: schema.title, body });
    if (schema.writers === 'human' && schema.format !== 'log') {
      needKey(session);
      sealSectionContent(p, session, n, section, body);
    }
    save(p, n);
    return { id };
  },

  removeSection(p, session, { id, section }) {
    const n = node(p, id);
    const s = n.sections.find((x) => x.id === section);
    if (!s) throw new OpError(`${id} has no section ${section}`);
    const schema = p.sections[section];
    if (boundIn(s.body).length || schema?.writers === 'human') {
      needKey(session);
      sealBindings(p, session, n, s.body, '');
      if (schema?.writers === 'human') {
        if (schema.format === 'log') {
          for (const e of logEntries(s.body)) if (e.id) addSeal(p, session, `node:${n.id}/entry:${section}:${e.id}`, entryHash(e), { revoked: true });
        } else addSeal(p, session, `node:${n.id}/section:${section}`, hashText(s.body), { revoked: true });
      }
    }
    n.sections = n.sections.filter((x) => x.id !== section);
    resealLocks(p, session, n);
    save(p, n);
    ensureSyncTask(p, n, `"${s.title}" was removed.`);
    return { id };
  },

  // One signed entry, so that two people appending never invalidate each other.
  addEntry(p, session, { id, section, title, body }) {
    const n = node(p, id);
    const s = n.sections.find((x) => x.id === section);
    if (!s) throw new OpError(`${id} has no section ${section}`);
    const schema = p.sections[section];
    if (schema?.format !== 'log') throw new OpError(`${section} isn't a log`);
    if (schema.writers === 'agent') throw new OpError(`${schema.title} is written by agents`);
    const human = schema.writers === 'human';
    if (human) needKey(session);
    const date = new Date().toISOString().slice(0, 10);
    const heading = title || `${date} · ${session?.human || 'agent'}`;
    const entry = { id: newId('e'), title: heading, body: clean(body) };
    s.body = clean(`${s.body}\n\n### ${heading} {#${entry.id}}\n${entry.body}`);
    if (human) addSeal(p, session, `node:${n.id}/entry:${section}:${entry.id}`, entryHash(entry));
    save(p, n);
    return { id, entry: entry.id };
  },

  // Bind a passage: the text must occur in the section as it stands.
  bind(p, session, { id, section, text, watch }) {
    needKey(session);
    const n = node(p, id);
    const s = n.sections.find((x) => x.id === section);
    if (!s) throw new OpError(`${id} has no section ${section}`);
    const at = s.body.indexOf(text);
    if (at < 0) throw new OpError('that text isn\'t in the section');
    const open = s.body.lastIndexOf('<bound', at);
    if (open >= 0 && s.body.indexOf('</bound>', open) >= at) throw new OpError('part of that text is already bound');
    if (s.body.slice(at, at + text.length).includes('<bound')) throw new OpError('part of that text is already bound');
    const bid = newId('b');
    s.body = `${s.body.slice(0, at)}<bound id="${bid}">${text}</bound>${s.body.slice(at + text.length)}`;
    addSeal(p, session, `node:${n.id}/bind:${bid}`, hashText(text));
    if (watch?.length) {
      n.meta.watch ||= {};
      n.meta.watch[bid] = watch;
    }
    resealLocks(p, session, n);
    save(p, n);
    return { id, binding: bid };
  },

  unbind(p, session, { id, binding }) {
    needKey(session);
    const n = node(p, id);
    for (const s of n.sections) {
      const hit = boundIn(s.body).find((b) => b.id === binding);
      if (!hit) continue;
      s.body = s.body.replace(`<bound id="${binding}">${hit.text}</bound>`, hit.text);
      addSeal(p, session, `node:${n.id}/bind:${binding}`, hashText(hit.text), { revoked: true });
      if (n.meta.watch) delete n.meta.watch[binding];
      resealLocks(p, session, n);
      save(p, n);
      return { id };
    }
    throw new OpError(`no binding ${binding} on ${id}`);
  },

  lock(p, session, { id, target = '*' }) {
    needKey(session);
    const n = node(p, id);
    const text = target === '*' ? n.sections.map((s) => `${s.id}\n${s.body}`).join('\n') : n.sections.find((s) => s.id === target)?.body;
    if (text === undefined) throw new OpError(`${id} has no section ${target}`);
    addSeal(p, session, `node:${n.id}/lock:${target}`, hashText(text));
    n.meta.locked = [...new Set([...(n.meta.locked || []), target])];
    save(p, n);
    return { id };
  },

  unlock(p, session, { id, target = '*' }) {
    needKey(session);
    const n = node(p, id);
    const text = target === '*' ? n.sections.map((s) => `${s.id}\n${s.body}`).join('\n') : n.sections.find((s) => s.id === target)?.body;
    addSeal(p, session, `node:${n.id}/lock:${target}`, hashText(text ?? ''), { revoked: true });
    n.meta.locked = (n.meta.locked || []).filter((x) => x !== target);
    if (!n.meta.locked.length) delete n.meta.locked;
    save(p, n);
    return { id };
  },

  // --- the schema -----------------------------------------------------------------------------

  saveSection(p, session, { section }) {
    const id = section.id || slug(section.title);
    if (!id) throw new OpError('a section needs a name');
    if (!FORMATS.includes(section.format)) throw new OpError(`unknown format ${section.format}`);
    if (!WRITERS.includes(section.writers)) throw new OpError(`unknown writers ${section.writers}`);
    const { _file, ...clean_ } = section;
    const next = { ...clean_, id };
    const oldSeal = activeSeal(p, `schema:${id}/contract`);
    const guarded = next.writers === 'human' || (next.fields || []).some((f) => f.bound) || oldSeal;
    if (guarded && (!oldSeal || oldSeal.hash !== contractHash(next))) addSeal(p, needKey(session), `schema:${id}/contract`, contractHash(next));
    p.store.write(p.p(`schema/sections/${id}.yaml`), toYaml(next));
    p.sections[id] = next;
    // Ticking "required" adds the section everywhere at once.
    for (const kind of next.required_for || []) {
      for (const n of p.nodesOfKind(kind)) {
        if (!n.sections.some((s) => s.id === id)) {
          ops.addSection(p, session, { id: n.id, section: id });
        }
      }
    }
    return { id };
  },

  // Content stays on nodes, flagged as orphaned. It's never silently lost.
  deleteSection(p, session, { id }) {
    if (!p.sections[id]) throw new OpError(`no section called ${id}`);
    const object = `schema:${id}/contract`;
    if (activeSeal(p, object)) addSeal(p, needKey(session), object, contractHash(p.sections[id]), { revoked: true });
    p.store.remove(p.p(`schema/sections/${id}.yaml`));
    delete p.sections[id];
    return { id };
  },

  saveKind(p, session, { kind }) {
    const id = kind.id || slug(kind.title);
    if (!id) throw new OpError('a kind needs a name');
    const { _file, ...rest } = kind;
    const next = { ...rest, id };
    const old = p.kinds[id];
    if (old && modeOf(old) !== modeOf(next)) throw new OpError('Change the mode with "Set mode", which is signed');
    p.store.write(p.p(`schema/kinds/${id}.yaml`), toYaml(next));
    p.kinds[id] = next;
    return { id };
  },

  // Which side is the truth is a human's decision, and signed, so that an agent can't escape
  // the strict check by switching a kind back.
  setMode(p, session, { kind, mode }) {
    needKey(session);
    const k = p.kinds[kind];
    if (!k) throw new OpError(`no kind called ${kind}`);
    if (!['adopting', 'design-led'].includes(mode)) throw new OpError(`unknown mode ${mode}`);
    const { _file, ...rest } = k;
    p.store.write(p.p(`schema/kinds/${kind}.yaml`), toYaml({ ...rest, mode }));
    k.mode = mode;
    addSeal(p, session, `kind:${kind}/mode`, hashText(mode));
    if (mode === 'design-led') {
      // Whatever was adopted so far is the agreed starting point.
      for (const n of p.nodesOfKind(kind)) {
        if (n.meta.status !== 'live') continue;
        n.meta.synced = syncHash(n, p.sections);
        save(p, n);
      }
    }
    return { kind };
  },

  // --- tasks ----------------------------------------------------------------------------------

  createTask(p, session, { title, type = 'decision', assignee = 'humans', about = [], body = '' }) {
    const id = newId('t', (x) => p.tasks.has(x));
    writeTask(p, { id, title, type, assignee, about, status: 'open', created_by: session?.human || 'human' }, body);
    return { id };
  },

  closeTask(p, session, { id, verdict, status = 'done' }) {
    const task = p.tasks.get(id);
    if (!task) throw new OpError(`no task called ${id}`);
    task.meta.status = status;
    if (verdict) task.meta.verdict = verdict;
    if (task.meta.type === 'feel-check') {
      needKey(session);
      task.meta.closed_by = session.human;
      addSeal(p, session, `task:${id}`, hashText(`${task.body}\n${task.meta.verdict || ''}`));
    }
    p.store.write(task.file, writeDoc(task.meta, task.body));
    return { id };
  },

  // An agent's request to change bound text, or to bind something. Only a person can accept it.
  acceptSuggestion(p, session, { id }) {
    needKey(session);
    const task = p.tasks.get(id);
    if (!task) throw new OpError(`no task called ${id}`);
    const { type, node: nodeId, section, text, binding, new_text: newText } = task.meta;
    if (type === 'bind-suggestion') ops.bind(p, session, { id: nodeId, section, text });
    else if (type === 'bound-edit') {
      const hit = p.binding(`${nodeId}#${binding}`);
      if (!hit) throw new OpError(`${nodeId}#${binding} no longer exists`);
      ops.setSection(p, session, {
        id: nodeId, section: hit.section.id,
        body: hit.section.body.replace(`<bound id="${binding}">${hit.text}</bound>`, `<bound id="${binding}">${newText}</bound>`),
      });
    } else throw new OpError(`${id} isn't a suggestion`);
    task.meta.status = 'done';
    task.meta.closed_by = session.human;
    p.store.write(task.file, writeDoc(task.meta, task.body));
    return { id };
  },

  // --- flags ----------------------------------------------------------------------------------

  // "Still true": only this, or a design change, removes a flag.
  approveFlag(p, session, { id, note }) {
    needKey(session);
    const flag = p.flags.get(id);
    if (!flag) throw new OpError(`no flag called ${id}`);
    flag.meta.status = 'approved';
    flag.meta.outcome = 'still-true';
    flag.meta.approved_by = session.human;
    if (note) flag.meta.note = note;
    addSeal(p, session, `flag:${id}`, flagHash(flag));
    p.store.write(flag.file, writeDoc(flag.meta, flag.body));
    return { id };
  },

  requestFix(p, session, { id, note }) {
    const flag = p.flags.get(id);
    if (!flag) throw new OpError(`no flag called ${id}`);
    flag.meta.status = 'fix-requested';
    const nodeId = flag.meta.binding.split('#')[0];
    const passage = p.binding(flag.meta.binding);
    const task = newId('t', (x) => p.tasks.has(x));
    writeTask(p, { id: task, type: 'code', assignee: 'agent', created_by: session?.human || 'human', about: [nodeId], flag: id, status: 'open', title: `Fix the code: ${nodeId} no longer matches its design` },
      `Flag ${id} says a code change may have broken this passage:\n\n> ${passage?.text || flag.meta.binding}\n\n${note ? `${note}\n\n` : ''}The change is in design/flags/${id}.md. Make the code keep this promise. The flag stays open until a person approves the result.`);
    flag.meta.fix_task = task;
    p.store.write(flag.file, writeDoc(flag.meta, flag.body));
    return { id, task };
  },

  changeDesign(p, session, { id, text, note }) {
    needKey(session);
    const flag = p.flags.get(id);
    if (!flag) throw new OpError(`no flag called ${id}`);
    const hit = p.binding(flag.meta.binding);
    if (!hit) throw new OpError(`${flag.meta.binding} no longer exists`);
    const [nodeId, bindId] = flag.meta.binding.split('#');
    ops.setSection(p, session, {
      id: nodeId, section: hit.section.id,
      body: hit.section.body.replace(`<bound id="${bindId}">${hit.text}</bound>`, `<bound id="${bindId}">${clean(text)}</bound>`),
    });
    flag.meta.status = 'approved';
    flag.meta.outcome = 'design-changed';
    flag.meta.approved_by = session.human;
    if (note) flag.meta.note = note;
    addSeal(p, session, `flag:${id}`, flagHash(flag));
    p.store.write(flag.file, writeDoc(flag.meta, flag.body));
    return { id };
  },

  // --- proposals ------------------------------------------------------------------------------

  // All or nothing, and only what was reviewed: the hash comes from the page you read.
  approveProposal(p, session, { id, hash }) {
    needKey(session);
    const proposal = p.proposals.get(id);
    if (!proposal) throw new OpError(`no proposal called ${id}`);
    if (proposal.meta.status !== 'pending') throw new OpError(`${id} is ${proposal.meta.status}`);
    if (proposal.section.writers === 'human') throw new OpError('agents can\'t propose human-only sections');
    const current = proposalHash(proposal);
    if (hash !== current) throw new OpError('This proposal changed after you opened it. Read it again.', 'stale');
    const section = { ...proposal.section };
    const applied = [];
    const dropped = [];
    ops.saveSection(p, session, { section });
    for (const [nodeId, body] of Object.entries(proposal.nodes)) {
      const n = p.node(nodeId);
      if (!n) {
        dropped.push(nodeId);
        continue;
      }
      if (!n.sections.some((s) => s.id === section.id)) n.sections.push({ id: section.id, title: section.title, body: clean(body) });
      else n.sections.find((s) => s.id === section.id).body = clean(body);
      save(p, n);
      ensureSyncTask(p, n, `The section "${section.title}" was added.`);
      applied.push(nodeId);
    }
    proposal.meta.status = 'approved';
    proposal.meta.approved_by = session.human;
    proposal.meta.applied = applied;
    if (dropped.length) proposal.meta.dropped = dropped;
    p.store.write(`${proposal.dir}/proposal.md`, writeDoc(proposal.meta, proposal.body));
    addSeal(p, session, `proposal:${id}`, current);
    return { id, applied, dropped };
  },

  rejectProposal(p, session, { id, reason }) {
    needKey(session);
    const proposal = p.proposals.get(id);
    if (!proposal) throw new OpError(`no proposal called ${id}`);
    proposal.meta.status = 'rejected';
    proposal.meta.rejected_by = session.human;
    if (reason) proposal.meta.reason = reason;
    p.store.write(`${proposal.dir}/proposal.md`, writeDoc(proposal.meta, proposal.body));
    p.store.move(proposal.dir, p.p(`proposals/rejected/${id}`));
    return { id };
  },

  // --- code ----------------------------------------------------------------------------------

  // Only what was read: the hash comes from the page that showed it.
  trustCode(p, session, { object, hash }) {
    needKey(session);
    const item = codeItem(p, object);
    if (!item) throw new OpError('That code is no longer there');
    if (item.hash !== hash) throw new OpError('This changed after you opened it. Read it again.', 'stale');
    addSeal(p, session, object, hash);
    return { object };
  },

  // --- layout ---------------------------------------------------------------------------------

  saveLayout(p, session, { positions }) {
    const file = p.p('layout.json');
    const old = p.store.exists(file) ? JSON.parse(p.store.read(file)) : {};
    const merged = { ...old, ...positions };
    const sorted = Object.fromEntries(Object.keys(merged).sort().map((k) => [k, merged[k]]));
    p.store.write(file, `${JSON.stringify(sorted, null, 1)}\n`);
    return {};
  },
};

export function blankBody(section) {
  if (section.format === 'fields') return writeFields(Object.fromEntries((section.fields || []).map((f) => [f.name, f.default ?? null])));
  return '';
}

// Identity, outside the op table: these involve a passphrase rather than a session.
export function createFirstOwner(p, id, name, passphrase, unlockFn) {
  if (p.humans.length) throw new OpError('This project already has people on its roster. An owner has to add you');
  const publicKey = ensureIdentity(id, passphrase);
  const session = { human: id, key: unlockFn(id, passphrase) };
  const entry = signRosterEntry(session, { id, name: name || id, role: 'owner', public_key: publicKey, added_by: id });
  p.store.write(p.p(`humans/${id}.yaml`), toYaml(entry));
  return session;
}

export function addHuman(p, session, { id, name, role = 'member', publicKey }) {
  needKey(session);
  if (p.human(session.human)?.role !== 'owner') throw new OpError('Only an owner can add people');
  if (p.human(id)) throw new OpError(`${id} is already on the roster`);
  const entry = signRosterEntry(session, { id, name: name || id, role, public_key: String(publicKey).replace(/\r\n?/g, '\n'), added_by: session.human });
  p.store.write(p.p(`humans/${id}.yaml`), toYaml(entry));
  return { id };
}

export function revokeHuman(p, session, { id, at = new Date().toISOString() }) {
  needKey(session);
  if (p.human(session.human)?.role !== 'owner') throw new OpError('Only an owner can revoke a key');
  const person = p.human(id);
  if (!person) throw new OpError(`${id} isn't on the roster`);
  const { _file, sig, ...rest } = person;
  const entry = signRosterEntry(session, { ...rest, added_by: person.added_by === id ? id : session.human, revoked_at: at });
  p.store.write(p.p(`humans/${id}.yaml`), toYaml(entry));
  return { id };
}


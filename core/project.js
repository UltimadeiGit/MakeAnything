// Reads a project's design folder into memory. Nothing here writes.
import path from 'node:path';
import { Store } from './store.js';
import { DESIGN, fromYaml, parseDoc, parseNode, boundIn, hashText, sha } from './format.js';

export const FORMAT_VERSION = 1;

const DEFAULT_CONFIG = {
  format: FORMAT_VERSION,
  name: null,
  assets: { roots: ['assets'], ignore: [] },
  red: { command: null },
  sync_command: null,
  review: { runner: 'claude-code', model: null, skip: [] },
  handlers: {},
};

export class Project {
  constructor(root) {
    this.store = new Store(root);
    this.root = this.store.root;
    this.errors = [];
    this.load();
  }

  p(rel) { return `${DESIGN}/${rel}`; }
  get exists() { return this.store.exists(this.p('project.yaml')); }

  attempt(file, fn) {
    try {
      return fn();
    } catch (e) {
      this.errors.push({ file, message: e.message });
      return null;
    }
  }

  yamlFile(rel) { return this.attempt(rel, () => fromYaml(this.store.read(rel)) || {}); }

  yamlFolder(dir) {
    const out = {};
    for (const f of this.store.list(this.p(dir))) {
      if (!f.endsWith('.yaml')) continue;
      const v = this.yamlFile(f);
      if (v) out[v.id || path.basename(f, '.yaml')] = { ...v, id: v.id || path.basename(f, '.yaml'), _file: f };
    }
    return out;
  }

  load() {
    const config = this.exists ? this.yamlFile(this.p('project.yaml')) : {};
    this.config = { ...DEFAULT_CONFIG, ...config, assets: { ...DEFAULT_CONFIG.assets, ...config?.assets }, red: { ...DEFAULT_CONFIG.red, ...config?.red }, review: { ...DEFAULT_CONFIG.review, ...config?.review } };
    this.config.name ||= path.basename(this.root);

    this.kinds = this.yamlFolder('schema/kinds');
    this.sections = this.yamlFolder('schema/sections');
    const links = this.store.exists(this.p('schema/links.yaml')) ? this.yamlFile(this.p('schema/links.yaml')) : {};
    this.linkTypes = links?.types || {};

    this.nodes = new Map();
    for (const f of this.store.list(this.p('nodes'))) {
      if (!f.endsWith('.md')) continue;
      const node = this.attempt(f, () => parseNode(this.store.read(f)));
      if (!node) continue;
      node.file = f;
      node.id = node.meta.id ?? path.basename(f, '.md');
      if (this.nodes.has(node.id)) this.errors.push({ file: f, message: `the id ${node.id} is also used by ${this.nodes.get(node.id).file}` });
      this.nodes.set(node.id, node);
    }

    this.tasks = this.docs('tasks');
    this.flags = this.docs('flags');
    this.proposals = this.loadProposals('proposals');
    this.rejected = this.loadProposals('proposals/rejected');

    this.humans = Object.values(this.yamlFolder('humans'));
    this.seals = new Map();
    for (const f of this.store.list(this.p('seals'))) {
      if (!f.endsWith('.yaml')) continue;
      const list = this.yamlFile(f);
      for (const seal of Array.isArray(list) ? list : []) {
        if (!this.seals.has(seal.object)) this.seals.set(seal.object, []);
        this.seals.get(seal.object).push({ ...seal, _file: f });
      }
    }
    return this;
  }

  docs(dir) {
    const out = new Map();
    for (const f of this.store.list(this.p(dir))) {
      if (!f.endsWith('.md')) continue;
      const doc = this.attempt(f, () => parseDoc(this.store.read(f)));
      if (doc) out.set(doc.meta.id ?? path.basename(f, '.md'), { id: doc.meta.id ?? path.basename(f, '.md'), ...doc, file: f });
    }
    return out;
  }

  loadProposals(dir) {
    const out = new Map();
    for (const id of this.store.dirs(this.p(dir))) {
      if (id === 'rejected') continue;
      const base = this.p(`${dir}/${id}`);
      const doc = this.attempt(`${base}/proposal.md`, () => parseDoc(this.store.read(`${base}/proposal.md`)));
      if (!doc) continue;
      const section = this.yamlFile(`${base}/section.yaml`);
      const nodes = {};
      for (const f of this.store.list(`${base}/nodes`)) nodes[path.basename(f, '.md')] = this.store.read(f);
      out.set(id, { id, ...doc, section, nodes, dir: base });
    }
    return out;
  }

  node(id) { return this.nodes.get(id); }
  human(id) { return this.humans.find((h) => h.id === id); }

  nodesOfKind(kind) { return [...this.nodes.values()].filter((n) => n.meta.kind === kind); }

  // What the binding on a node is, by "node#binding".
  binding(ref) {
    const [nodeId, bindId] = String(ref).split('#');
    const node = this.node(nodeId);
    if (!node) return null;
    for (const section of node.sections) {
      const hit = boundIn(section.body).find((b) => b.id === bindId);
      if (hit) return { node, section, ...hit, ref };
    }
    return null;
  }

  allBindings() {
    const out = [];
    for (const node of this.nodes.values()) {
      for (const section of node.sections) for (const b of boundIn(section.body)) out.push({ node, section, ...b, ref: `${node.id}#${b.id}` });
    }
    return out;
  }

  // Where the seals for an object live. One small file per thing keeps merges easy.
  sealFile(object) {
    const [group, name] = object.split('/')[0].split(':');
    return this.p(`seals/${group}/${name}.yaml`);
  }

  // The newest seal on an object with a valid signature, or null.
  sealOf(object) {
    const list = this.seals.get(object) || [];
    return list.length ? list[list.length - 1] : null;
  }
}

export function proposalHash(proposal) {
  const parts = [hashText(proposal.body), JSON.stringify(stable(proposal.section))];
  for (const id of Object.keys(proposal.nodes).sort()) parts.push(`${id}\n${hashText(proposal.nodes[id])}`);
  return sha(parts.join('\n'));
}

export function contractHash(section) {
  const bound = (section.fields || []).filter((f) => f.bound).map((f) => f.name).sort();
  return sha(JSON.stringify({ writers: section.writers || 'any', bound }));
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().filter((k) => !k.startsWith('_')).map((k) => [k, stable(value[k])]));
  }
  return value;
}

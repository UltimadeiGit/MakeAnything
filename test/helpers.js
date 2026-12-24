import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Project } from '../core/project.js';
import { createFirstOwner, ops, addHuman } from '../core/ops.js';
import { createIdentity, unlock } from '../core/sign.js';
import { toYaml } from '../core/format.js';

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEBgIApD5fRAAAAABJRU5ErkJggg==', 'base64');
export function png(width, height) {
  const b = Buffer.from(PNG);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

export const sh = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// A small game in a repo, with one kind and a signed first owner.
export function makeGame({ git = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-game-'));
  process.env.MAKEANYTHING_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-home-'));
  delete process.env.MAKEANYTHING_ROOT_KEY;
  const w = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  };
  w('design/project.yaml', toYaml({ format: 1, name: 'game', assets: { roots: ['assets'] }, handlers: { 'sprite-strip': { manifest: 'assets/strips.toml' } } }));
  w('design/schema/links.yaml', toYaml({ types: { relates: { title: 'relates to' } } }));
  w('design/schema/kinds/item.yaml', toYaml({ id: 'item', title: 'Item', slots: { icon: { path: 'assets/{id}.png' } } }));
  w('design/schema/sections/feel.yaml', toYaml({ id: 'feel', title: 'Feel', format: 'text', writers: 'any', applies_to: ['item'] }));
  w('design/schema/sections/sim.yaml', toYaml({ id: 'sim', title: 'Simulation', format: 'table', writers: 'agent', applies_to: '*' }));
  w('assets/strips.toml', '# Frames\n\n[sword]\nwidth = 32\ntimes = [100]\n');
  w('assets/sword.png', png(32, 32));
  w('src/sword.txt', 'dash = short\n');
  w('design/nodes/item/sword.md', '---\nid: sword\nkind: item\ntitle: Sword\nstatus: draft\nslots:\n  icon:\n    class: real\n    path: assets/sword.png\n    origin: human\n---\n## Feel {#feel}\nA quick dash. Letting go cuts it short. Nothing else matters.\n');
  const p = new Project(root);
  const session = createFirstOwner(p, 'ada', 'Ada', 'correct horse', unlock);
  p.load();
  ops.saveSection(p, session, { section: { id: 'playtest', title: 'Playtest Notes', format: 'log', writers: 'human', applies_to: ['item'] } });
  p.load();
  if (git) {
    sh(root, 'init', '--quiet', '-b', 'main');
    sh(root, 'config', 'user.email', 'test@example.com');
    sh(root, 'config', 'user.name', 'test');
    sh(root, 'add', '-A');
    sh(root, 'commit', '--quiet', '-m', 'start');
  }
  return { root, p, session, w, reload: () => new Project(root), read: (rel) => fs.readFileSync(path.join(root, rel), 'utf8') };
}

export function secondHuman(p, owner, id = 'grace') {
  const publicKey = createIdentity(id, 'another passphrase');
  addHuman(p, owner, { id, name: id, publicKey });
  return { human: id, key: unlock(id, 'another passphrase') };
}

export const errorsOf = (issues) => issues.filter((i) => i.severity === 'error');

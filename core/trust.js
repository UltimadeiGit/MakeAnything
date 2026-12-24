// Code in the project runs with a person's full powers: an adapter in the server, a handler in the
// browser tab that can sign, a run command on this machine. An agent can write any of those as plain
// files, so none of them is loaded or run until a person has signed that exact content.
import { sha } from './format.js';
import { rosterProblems, sealIsValid, signerValidAt } from './sign.js';
import { fromYaml } from './format.js';
import { isRepo, listAt, refExists, showFile } from './git.js';

export const EXEC_OBJECT = 'code:project-exec';

const codeFiles = (p) => ['adapters', 'handlers'].flatMap((d) => p.store.list(p.p(d))).filter((f) => /\.m?js$/.test(f));
export const codeObject = (file) => `code:${file}`;

// The settings that name a command to run.
export function execSettings(p) {
  const agent = p.config.agent || {};
  const command = agent.runner === 'command' ? agent.command || null : null;
  const sync = p.config.sync_command || null;
  return command || sync ? { command, sync_command: sync } : null;
}

function committedRoot(p) {
  if (!isRepo(p.root) || !refExists(p.root, 'HEAD')) return null;
  const people = listAt(p.root, 'HEAD', p.p('humans')).map((f) => fromYaml(showFile(p.root, 'HEAD', f) || '') || {});
  return people.find((h) => h.added_by === h.id)?.public_key?.trim() || (people.length ? 'someone' : null);
}

// Whether the people who can sign are who they should be: a valid roster, with the root that was committed.
function rosterSound(p) {
  if (p.rosterSound !== undefined) return p.rosterSound;
  const root = committedRoot(p);
  const mine = p.humans.find((h) => h.added_by === h.id)?.public_key?.trim();
  p.rosterSound = !rosterProblems(p.humans).length && (!root || root === mine);
  return p.rosterSound;
}

// With nobody on the roster yet there's nobody to ask, unless a roster has been deleted since it was committed.
export const noSignersYet = (p) => !p.humans.length && !committedRoot(p);

function vouched(p, object, hash) {
  if (noSignersYet(p)) return true;
  if (!rosterSound(p)) return false;
  const seal = p.sealOf(object);
  if (!seal || seal.revoked || seal.hash !== hash) return false;
  const who = p.human(seal.signer);
  return sealIsValid(seal, who?.public_key) && signerValidAt(who, seal.at);
}

const fileHash = (p, file) => sha(p.store.readBuffer(file));
const execHash = (settings) => sha(JSON.stringify(settings));

export const codeTrusted = (p, file) => vouched(p, codeObject(file), fileHash(p, file));

export function execTrusted(p) {
  const settings = execSettings(p);
  return !settings || vouched(p, EXEC_OBJECT, execHash(settings));
}

// Everything waiting for a person's signature.
export function untrustedCode(p) {
  if (noSignersYet(p)) return [];
  const out = codeFiles(p).filter((f) => !codeTrusted(p, f)).map((f) => codeItem(p, codeObject(f)));
  if (!execTrusted(p)) out.push(codeItem(p, EXEC_OBJECT));
  return out;
}

export function codeItem(p, object) {
  if (object === EXEC_OBJECT) {
    const settings = execSettings(p);
    if (!settings) return null;
    const lines = Object.entries(settings).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
    return { object, label: 'Commands in design/project.yaml', file: p.p('project.yaml'), text: lines.join('\n'), hash: execHash(settings), why: 'MakeAnything runs these on your machine.' };
  }
  const file = object.replace(/^code:/, '');
  if (!codeFiles(p).includes(file)) return null;
  const where = file.includes('/handlers/') ? 'in your browser, where it could use your unlocked key' : 'on your machine, with your permissions';
  return { object, label: file, file, text: p.store.read(file), hash: fileHash(p, file), why: `This runs ${where}.` };
}

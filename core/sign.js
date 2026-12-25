// Human signatures. Each person has an Ed25519 key pair: the public half is in the repo, and the
// private half is in ~/.makeanything, encrypted with a passphrase. Verifying needs only public keys.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const keyHome = () => process.env.MAKEANYTHING_HOME || path.join(os.homedir(), '.makeanything');
const keyFile = (id) => path.join(keyHome(), 'keys', `${id}.pem`);

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function checkId(id) {
  if (!/^[a-z0-9][\w-]*$/i.test(id)) throw new Error('an id may hold letters, digits, - and _');
}

export function createIdentity(id, passphrase) {
  checkId(id);
  if (!passphrase || passphrase.length < 8) throw new Error('the passphrase needs at least 8 characters');
  if (fs.existsSync(keyFile(id))) throw new Error(`there is already a key for ${id} on this machine`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase },
  });
  fs.mkdirSync(path.dirname(keyFile(id)), { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile(id), privateKey, { mode: 0o600 });
  return publicKey;
}

export const hasIdentity = (id) => fs.existsSync(keyFile(id));
export function localIdentities() {
  const dir = path.join(keyHome(), 'keys');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.pem')).map((f) => f.slice(0, -4)) : [];
}

// Returns the key held in memory for this session. A wrong passphrase throws.
export function unlock(id, passphrase) {
  if (!hasIdentity(id)) throw new Error(`no key for ${id} on this machine`);
  try {
    return crypto.createPrivateKey({ key: fs.readFileSync(keyFile(id), 'utf8'), passphrase });
  } catch {
    throw new Error('wrong passphrase');
  }
}

// A key belongs to a person, not a project. So this uses the one on this machine if there is one, which
// takes its passphrase, and otherwise makes it.
export function ensureIdentity(id, passphrase) {
  checkId(id);
  if (!hasIdentity(id)) return createIdentity(id, passphrase);
  return crypto.createPublicKey(unlock(id, passphrase)).export({ type: 'spki', format: 'pem' });
}

export function signRecord(key, record) {
  return crypto.sign(null, Buffer.from(canonical(record)), key).toString('base64');
}

export function verifyRecord(publicKeyPem, record, signature) {
  try {
    return crypto.verify(null, Buffer.from(canonical(record)), crypto.createPublicKey(publicKeyPem), Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

// A seal says that this person vouches for this exact content of this object.
export function makeSeal(session, object, hash, { revoked } = {}) {
  const record = { object, hash, signer: session.human, at: new Date().toISOString(), ...(revoked ? { revoked: true } : {}) };
  return { ...record, sig: signRecord(session.key, record) };
}

const sealBody = ({ sig, _file, ...record }) => record;

export function sealIsValid(seal, publicKeyPem) {
  return !!publicKeyPem && !!seal.sig && verifyRecord(publicKeyPem, sealBody(seal), seal.sig);
}

// A person on the roster. Everyone is signed for by an owner, and the first owner by themselves.
const rosterBody = (h) => ({ id: h.id, role: h.role, public_key: h.public_key, added_by: h.added_by, revoked_at: h.revoked_at });

export function signRosterEntry(signerSession, person) {
  const entry = { ...person, added_by: person.added_by ?? signerSession.human };
  return { ...entry, sig: signRecord(signerSession.key, rosterBody(entry)) };
}

// Two copies of a key are the same if the key itself is, however they were pasted. Environment variables
// in particular rarely keep a PEM's line breaks, above all on Windows, and may hold only the base64.
const keyBody = (key) => String(key ?? '').replace(/\\[rn]/g, ' ').replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
export const sameKey = (a, b) => !!keyBody(a) && keyBody(a) === keyBody(b);

export function rosterProblems(humans, pinnedRoot = process.env.MAKEANYTHING_ROOT_KEY) {
  const problems = [];
  const byId = new Map(humans.map((h) => [h.id, h]));
  const roots = humans.filter((h) => h.added_by === h.id);
  if (humans.length && roots.length !== 1) problems.push(`there must be exactly one first owner, who signed for themselves; there are ${roots.length}`);
  for (const root of roots) {
    if (root.role !== 'owner') problems.push(`${root.id} signed for themselves, but isn't an owner`);
    if (pinnedRoot?.trim() && !sameKey(root.public_key, pinnedRoot)) {
      const cut = !keyBody(pinnedRoot);
      problems.push(cut ? `MAKEANYTHING_ROOT_KEY holds no key, only its header: it was probably cut off at the first line. Set it to the long line of base64 between the BEGIN and END lines` : `${root.id}'s key isn't the root key pinned in MAKEANYTHING_ROOT_KEY`);
    }
  }
  for (const h of humans) {
    const by = byId.get(h.added_by);
    if (!by) problems.push(`${h.id} was added by ${h.added_by}, who isn't on the roster`);
    else if (by.role !== 'owner') problems.push(`${h.id} was added by ${h.added_by}, who isn't an owner`);
    else if (!verifyRecord(by.public_key, rosterBody(h), h.sig || '')) problems.push(`${h.id}'s roster entry has no valid signature from ${h.added_by}`);
  }
  return problems;
}

// Revoking a key keeps what it signed before that time.
export function signerValidAt(person, at) {
  return !!person && (!person.revoked_at || new Date(at) < new Date(person.revoked_at));
}

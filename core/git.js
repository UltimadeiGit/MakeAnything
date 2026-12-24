import { execFileSync, spawnSync } from 'node:child_process';

export function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
}

export function tryGit(root, ...args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  return r.status === 0 ? r.stdout : null;
}

export const isRepo = (root) => tryGit(root, 'rev-parse', '--is-inside-work-tree')?.trim() === 'true';
export const refExists = (root, ref) => tryGit(root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`) !== null;
export const currentBranch = (root) => tryGit(root, 'rev-parse', '--abbrev-ref', 'HEAD')?.trim() || null;
export const showFile = (root, ref, rel) => tryGit(root, 'show', `${ref}:${rel}`);
export const listAt = (root, ref, dir) => (tryGit(root, 'ls-tree', '-r', '--name-only', ref, '--', dir) || '').split('\n').filter(Boolean);

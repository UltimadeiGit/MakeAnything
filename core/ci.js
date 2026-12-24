// One pull request for a review, holding both RED's notes and MakeAnything's flags. The job that
// runs this has no key and runs no agent, and takes nothing but those files.
import fs from 'node:fs';
import { git } from './git.js';
import { spawnSync } from 'node:child_process';
import { hasRed } from './red.js';
import { REVIEW_BRANCH } from './review.js';

const RED_FILES = /(\.red|(^|\/)red\.toml|(^|\/)red\/.+)$/;
const OUR_FILES = /^design\/flags\/[^/]+\.md$/;

export function allowedFile(p, file) {
  return OUR_FILES.test(file) || (hasRed(p) && RED_FILES.test(file));
}

// Stages only what a review may change, and writes it as a patch. Returns whether there is any.
export function pack(p, out) {
  const specs = ['design/flags'];
  if (hasRed(p)) specs.push(':(glob)**/*.red', ':(glob)**/red.toml', ':(glob)**/red/**');
  git(p.root, 'add', '--all');
  const patch = git(p.root, 'diff', '--cached', '--binary', '--', ...specs);
  git(p.root, 'reset', '--quiet');
  fs.writeFileSync(out, patch);
  return patch.length > 0;
}

function gh(root, args, env) {
  const r = spawnSync('gh', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
  if (r.status !== 0) throw new Error(`gh ${args[0]} ${args[1]} failed: ${r.stderr || r.stdout}`);
  return r.stdout;
}

export function propose(p, { patch, onto, body = '', remote = 'origin', push = true }) {
  git(p.root, 'apply', '--index', patch);
  const files = git(p.root, 'diff', '--cached', '--name-only').split('\n').filter(Boolean);
  const stray = files.filter((f) => !allowedFile(p, f));
  if (stray.length) {
    git(p.root, 'reset', '--hard', '--quiet');
    throw new Error(`The patch changes more than a review may: ${stray.join(', ')}`);
  }
  const red = files.some((f) => RED_FILES.test(f));
  const flags = files.some((f) => OUR_FILES.test(f));
  const title = red && flags ? 'Bring the notes up to date, and flag design promises at risk'
    : red ? 'Bring the notes back in line with the code' : 'Flag design promises at risk';
  const from = `${REVIEW_BRANCH}${onto}`;
  git(p.root, 'checkout', '--quiet', '-B', from);
  git(p.root, '-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit', '--quiet', '--message', title);
  if (!push) return { from, title, files };
  git(p.root, 'push', '--quiet', '--force', remote, `HEAD:refs/heads/${from}`);
  const found = gh(p.root, ['pr', 'list', '--head', from, '--base', onto, '--state', 'open', '--json', 'number', '--jq', '.[0].number // empty']).trim();
  const bodyFile = `${patch}.body.md`;
  fs.writeFileSync(bodyFile, body);
  if (found) gh(p.root, ['pr', 'edit', found, '--title', title, '--body-file', bodyFile]);
  else gh(p.root, ['pr', 'create', '--head', from, '--base', onto, '--title', title, '--body-file', bodyFile]);
  return { from, title, files, updated: !!found };
}


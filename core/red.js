// Working beside RED. RED isn't imported: its notes are read as files, and the program itself is
// run through a command set per project, because a project may wrap it (DNGN runs tools/red.mjs).
import { spawnSync } from 'node:child_process';

export const hasRed = (p) => p.store.exists('red.toml');

export function redCommand(p) {
  if (p.config.red?.command) return p.config.red.command;
  if (!hasRed(p)) return null;
  return p.store.exists('tools/red.mjs') ? 'node tools/red.mjs' : 'npx --yes github:UltimadeiGit/RED';
}

export function runRed(p, ...args) {
  const command = redCommand(p);
  if (!command) return { ran: false };
  const r = spawnSync(`${command} ${args.map((a) => `'${a.replace(/'/g, "'\\''")}'`).join(' ')}`, {
    cwd: p.root, shell: true, encoding: 'utf8', maxBuffer: 1 << 28,
  });
  return { ran: true, ok: r.status === 0, status: r.status, output: `${r.stdout || ''}${r.stderr || ''}` };
}

// The notes in a file's .red, with the lines they cover. Read directly, so no RED is needed.
export function notesOn(p, source) {
  const rel = `${source}.red`;
  if (!p.store.exists(rel)) return [];
  const notes = [];
  let now = null;
  let inMeta = false;
  for (const line of p.store.read(rel).split('\n')) {
    const head = line.match(/^## ([\w-]+)\s*$/);
    if (head) {
      now = { id: head[1], start: null, end: null, whole: false, body: [] };
      notes.push(now);
      inMeta = true;
    } else if (now && inMeta) {
      if (!line.trim()) {
        inMeta = false;
        continue;
      }
      const at = line.match(/^at:\s*(?:(file)|(\d+)(?:-(\d+))?)\s*$/);
      if (at) {
        now.whole = !!at[1];
        now.start = at[2] ? Number(at[2]) : null;
        now.end = at[3] ? Number(at[3]) : now.start;
      }
    } else if (now) now.body.push(line);
  }
  return notes.map((n) => ({ ...n, body: n.body.join('\n').trim() }));
}

// A code reference on a node: "path", or "path#note" where the project has RED.
export function targetProblem(p, target) {
  const [file, note] = String(target).split('#');
  if (!p.store.exists(file)) return `no file ${file}`;
  if (note && !notesOn(p, file).some((n) => n.id === note)) {
    return hasRed(p) ? `${file} has no RED note called ${note}` : `${target} names a RED note, but this project has no RED`;
  }
  return null;
}

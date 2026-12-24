// `mk review`: an agent judges whether a code change puts any bound passage at risk. The agent only
// gives verdicts and reasons. This code checks them, and writes the flags, with the diff taken from
// git so that the evidence can't be made up.
import fs from 'node:fs';
import { DESIGN, hashText, newId, writeDoc } from './format.js';
import { currentBranch, refExists, tryGit } from './git.js';
import { hasRed, notesOn } from './red.js';
import { runAgent } from './runners.js';

const ATTEMPTS = 3;
const BATCH = 30;
const PROMPT_LINES = 800;
const FLAG_LINES = 4000;
const VERDICTS = ['clear', 'flag', 'unsure'];
export const REVIEW_BRANCH = 'make/review/';
const NOT_REVIEWED = [REVIEW_BRANCH, 'red/notes/'];

// RED's files describe the code, and the design folder is what's being protected: neither is the change.
const excluded = (file, skip = []) => file === DESIGN || file.startsWith(`${DESIGN}/`) || file.endsWith('.red') || /(^|\/)red\.toml$/.test(file) || /(^|\/)red\//.test(file) || skip.some((s) => file === s || file.startsWith(`${s}/`));

// What changed, by file. A submodule is expanded into what changed inside it, because an engine
// update can break a promise just as the game's own code can.
export function gatherChanges(p, base, head) {
  const raw = tryGit(p.root, 'diff', '--raw', '--no-abbrev', '--no-renames', base, head);
  if (raw === null) throw new Error(`can't compare ${base} with ${head}`);
  const changes = [];
  for (const line of raw.split('\n').filter(Boolean)) {
    const m = line.match(/^:(\d+) (\d+) (\w+) (\w+) \w+\t(.+)$/);
    if (!m) continue;
    const [, oldMode, newMode, oldSha, newSha, file] = m;
    if (excluded(file, p.config.review?.skip)) continue;
    if (oldMode === '160000' || newMode === '160000') {
      const text = p.store.exists(`${file}/.git`) ? tryGit(`${p.root}/${file}`, 'diff', oldSha, newSha) : null;
      if (text === null) {
        changes.push({ file, submodule: true, text: `The submodule ${file} moved from ${oldSha} to ${newSha}, and what changed inside it can't be read here.` });
        continue;
      }
      for (const part of splitDiff(text)) changes.push({ file: `${file}/${part.file}`, submodule: file, text: part.text });
      continue;
    }
    changes.push({ file, text: tryGit(p.root, 'diff', base, head, '--', file) ?? '' });
  }
  return changes;
}

function splitDiff(text) {
  return text.split(/^(?=diff --git )/m).filter(Boolean).map((part) => {
    const m = part.match(/^diff --git a\/(.+?) b\//);
    return { file: m ? m[1] : '?', text: part };
  });
}

const fence = (text) => '`'.repeat(Math.max(3, ...(text.match(/`+/g) || []).map((t) => t.length + 1)));

function clip(text, most) {
  const lines = text.split('\n');
  return lines.length <= most ? text : `${lines.slice(0, most).join('\n')}\n... ${lines.length - most} more line(s) not shown; read the file itself`;
}

function hunks(text) {
  return [...text.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)].map((m) => [Number(m[1]), Number(m[1]) + Number(m[2] ?? 1)]);
}

// RED's notes near the change say what must stay true there, which the judge can't get from a diff.
function nearbyNotes(p, changes) {
  if (!hasRed(p)) return '';
  const out = [];
  let room = 12000;
  for (const change of changes) {
    if (change.submodule) continue;
    const ranges = hunks(change.text);
    for (const note of notesOn(p, change.file)) {
      if (note.whole || note.start == null) continue;
      if (!ranges.some(([a, b]) => note.start <= b && note.end >= a)) continue;
      const piece = `### ${change.file}#${note.id}\n${note.body.slice(0, 1500)}`;
      if (piece.length > room) continue;
      room -= piece.length;
      out.push(piece);
    }
  }
  return out.length ? `## Notes on the code that changed\n\nThese are the project's own notes on what this code is for. They describe the code, which may have moved on from them.\n\n${out.join('\n\n')}` : '';
}

function liveBindings(p) {
  return p.allBindings().filter((b) => b.node.meta.status === 'live');
}

function describePassage(p, b) {
  const approvals = [...p.flags.values()].filter((f) => f.meta.binding === b.ref && f.meta.status === 'approved' && f.meta.outcome === 'still-true');
  const lines = [`### \`${b.ref}\``, `On the ${b.node.meta.kind} "${b.node.meta.title || b.node.id}", in "${b.section.title}":`, '', `> ${b.text.replace(/\n/g, '\n> ')}`];
  const watch = b.node.meta.watch?.[b.id];
  if (watch?.length) lines.push('', `Look first at: ${watch.join(', ')}`);
  if (b.node.meta.code?.length) lines.push('', `This node's code: ${b.node.meta.code.join(', ')}`);
  if (approvals.length) {
    lines.push('', 'A person has already accepted these changes as keeping this promise:');
    for (const a of approvals.slice(-3)) {
      const diff = a.body.match(/## Change\n([\s\S]*)$/)?.[1] || '';
      lines.push(`- In ${(a.meta.files || []).join(', ')}: ${(a.body.match(/## Why\n([\s\S]*?)\n\n## Change/)?.[1] || '').trim()}${a.meta.note ? ` They said: "${a.meta.note}"` : ''}`, clip(diff.trim(), 40));
    }
  }
  return lines.join('\n');
}

function parseAnswer(text) {
  const end = text.lastIndexOf(']');
  for (let start = text.lastIndexOf('[', end); start >= 0; start = text.lastIndexOf('[', start - 1)) {
    try {
      const list = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(list) && list.every((v) => v && typeof v === 'object')) return list;
    } catch { /* keep looking for where the list begins */ }
  }
  throw new Error('there is no JSON list in the answer');
}

export function checkVerdicts(list, refs, files) {
  const errors = [];
  const known = new Set(files);
  for (const ref of refs) {
    const given = list.filter((v) => v.binding === ref);
    if (given.length !== 1) {
      errors.push(`there must be exactly one verdict on ${ref}; there are ${given.length}`);
      continue;
    }
    const { verdict, why, files: cited } = given[0];
    if (!VERDICTS.includes(verdict)) errors.push(`${ref}: the verdict must be one of ${VERDICTS.join(', ')}`);
    if (typeof why !== 'string' || why.trim().length < 15) errors.push(`${ref}: "why" must say, in a sentence, what in the code settles it`);
    if (verdict !== 'clear') {
      if (!Array.isArray(cited) || !cited.length) errors.push(`${ref}: "files" must list the changed files the reason rests on`);
      else for (const f of cited) if (!known.has(f)) errors.push(`${ref}: ${f} isn't one of the changed files`);
    }
  }
  for (const v of list) if (!refs.includes(v.binding)) errors.push(`${v.binding} isn't one of the passages`);
  return errors;
}

async function judgeBatch(p, batch, changes, opts) {
  const template = fs.readFileSync(new URL('../prompts/judge.md', import.meta.url), 'utf8');
  const refs = batch.map((b) => b.ref);
  const files = changes.map((c) => c.file);
  const diffs = changes.map((c) => {
    const text = clip(c.text, PROMPT_LINES);
    const f = fence(text);
    return `### ${c.file}${c.submodule ? ' (in a submodule)' : ''}\n${f}diff\n${text}\n${f}`;
  }).join('\n\n');
  let feedback = '';
  let last = [];
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const prompt = template
      .replace('{{passages}}', () => batch.map((b) => describePassage(p, b)).join('\n\n'))
      .replace('{{files}}', () => files.join(', '))
      .replace('{{diffs}}', () => diffs)
      .replace('{{notes}}', () => nearbyNotes(p, changes))
      .replace('{{refs}}', () => refs.map((r) => `\`${r}\``).join(', '))
      .replace('{{feedback}}', () => feedback);
    if (opts.dryRun) return { prompt, verdicts: [] };
    const text = await runAgent(prompt, { ...opts, cwd: p.root });
    let list;
    let errors;
    try {
      list = parseAnswer(text);
      errors = checkVerdicts(list, refs, files);
    } catch (e) {
      list = [];
      errors = [e.message];
    }
    if (!errors.length) return { verdicts: list };
    last = list;
    feedback = `## Your last answer had problems\n\n${errors.map((e) => `- ${e}`).join('\n')}\n\nAnswer again, in full.`;
    opts.say?.(`  the judge's answer had problems (attempt ${attempt}): ${errors[0]}`);
  }
  // Whatever it could not settle counts as a flag. A person looks, rather than nobody.
  const usable = last.filter((v) => refs.includes(v.binding) && !checkVerdicts([v], [v.binding], files).length);
  const settled = new Set(usable.map((v) => v.binding));
  for (const ref of refs) {
    if (!settled.has(ref)) usable.push({ binding: ref, verdict: 'unsure', why: 'The judge gave no usable verdict on this passage, so a person should look at the whole change.', files });
  }
  return { verdicts: usable, unsettled: true };
}

function capture(changes, files) {
  const chosen = changes.filter((c) => files.includes(c.file));
  return chosen.map((c) => c.text.trimEnd()).join('\n');
}

// One flag per passage per branch: a new push updates it. A change a person has already accepted
// isn't raised again.
export function recordFlag(p, verdict, { base, head, branch, changes, reporter }) {
  const files = verdict.files?.length ? verdict.files : changes.map((c) => c.file);
  const diff = capture(changes, files);
  const diffHash = hashText(diff).slice(0, 16);
  const flags = [...p.flags.values()].filter((f) => f.meta.binding === verdict.binding);
  if (flags.some((f) => f.meta.status === 'approved' && f.meta.diff_hash === diffHash)) return { suppressed: true };
  const open = flags.find((f) => f.meta.status !== 'approved' && f.meta.branch === branch);
  // Unchanged evidence leaves the file alone. Rewriting it would make a new patch, and so a new pull
  // request, whose merge would start another review, for ever.
  if (open?.meta.diff_hash === diffHash) return { id: open.id, unchanged: true };
  const id = open?.id || newId('f', (x) => p.flags.has(x));
  const lines = diff.split('\n');
  const shown = lines.length > FLAG_LINES ? `${lines.slice(0, FLAG_LINES).join('\n')}\n... ${lines.length - FLAG_LINES} more line(s); see the commits` : diff;
  const f = fence(shown);
  const meta = {
    id, binding: verdict.binding, status: open?.meta.status === 'fix-requested' ? 'fix-requested' : 'open', verdict: verdict.verdict,
    reported_by: reporter, branch, base, head, files, diff_hash: diffHash,
    created_at: open?.meta.created_at || new Date().toISOString(), updated_at: new Date().toISOString(),
    ...(open?.meta.fix_task ? { fix_task: open.meta.fix_task } : {}),
  };
  const body = `## Why\n${verdict.why.trim()}\n\n## Change\n${f}diff\n${shown}\n${f}`;
  const file = open?.file || p.p(`flags/${id}.md`);
  p.store.write(file, writeDoc(meta, body));
  p.flags.set(id, { id, meta, body, file });
  return { id, updated: !!open };
}

// Returns what happened. `judged` is false if the agent couldn't be run, which isn't the same as clean.
export async function review(p, opts = {}) {
  const say = opts.say || (() => {});
  const branch = opts.branch || currentBranch(p.root) || 'HEAD';
  const runner = opts.runner || p.config.review?.runner || 'claude-code';
  const model = opts.model || p.config.review?.model;
  const head = opts.head || 'HEAD';
  const result = { judged: false, branch, verdicts: [], flags: [], suppressed: 0, note: '' };

  if (NOT_REVIEWED.some((prefix) => branch.startsWith(prefix))) {
    result.judged = true;
    result.note = `${branch} only holds reviews and notes, so there's nothing to judge`;
    return result;
  }
  // A first push, or a run started by hand, has no earlier commit to compare with.
  const base = opts.base && !/^0+$/.test(opts.base) ? opts.base : `${head}~1`;
  if (!refExists(p.root, base)) throw new Error(`can't compare with ${base}`);

  // Merging a review, or a person's approval, changes no code, so there's nothing new to judge.
  const last = (tryGit(p.root, 'diff', '--name-only', `${head}^1`, head) || '').split('\n').filter(Boolean);
  if (!opts.all && last.length && last.every((f) => excluded(f, p.config.review?.skip))) {
    result.judged = true;
    result.note = 'the latest commit changed no code, so there\'s nothing new to judge';
    return result;
  }

  const changes = gatherChanges(p, base, head);
  const bindings = liveBindings(p);
  if (!changes.length || !bindings.length) {
    result.judged = true;
    result.note = !changes.length ? 'no code changed' : 'no live node has a bound passage';
    return result;
  }
  say(`judging ${bindings.length} passage(s) against ${changes.length} changed file(s), with ${runner}`);

  for (let i = 0; i < bindings.length; i += BATCH) {
    let out;
    try {
      out = await judgeBatch(p, bindings.slice(i, i + BATCH), changes, { runner, command: opts.command, model, dryRun: opts.dryRun, say });
    } catch (e) {
      result.note = e.message;
      return result;
    }
    if (opts.dryRun) {
      result.prompt = out.prompt;
      result.note = 'dry run: nothing was sent to an agent';
      return result;
    }
    result.verdicts.push(...out.verdicts);
    if (out.unsettled) result.unsettled = true;
  }

  const reporter = { runner, ...(model ? { model } : {}), ...(opts.run ? { run: opts.run } : {}) };
  for (const verdict of result.verdicts) {
    if (verdict.verdict === 'clear') continue;
    const done = recordFlag(p, verdict, { base, head: tryGit(p.root, 'rev-parse', head)?.trim() || head, branch, changes, reporter });
    if (done.suppressed) result.suppressed++;
    else {
      result.flags.push(done.id);
      if (done.unchanged) result.unchanged = (result.unchanged || 0) + 1;
    }
  }
  result.judged = true;
  return result;
}

export function reviewReport(p, result) {
  const lines = ['### Design review'];
  if (!result.judged) {
    lines.push('', `**Not judged.** ${result.note} This does not mean the change is clean.`);
    return lines.join('\n');
  }
  if (result.note) lines.push('', result.note);
  const cell = (t) => String(t).replace(/\|/g, '\\|').replace(/\n+/g, ' ');
  if (result.verdicts.length) {
    lines.push('', '| Passage | Verdict | Why |', '|---|---|---|');
    for (const v of result.verdicts) lines.push(`| \`${v.binding}\` | ${v.verdict} | ${cell(v.why)} |`);
  }
  if (result.suppressed) lines.push('', `${result.suppressed} flag(s) weren't raised because a person has already accepted that change.`);
  if (result.flags.length) lines.push('', `**${result.flags.length} flag(s) need a person's approval in the MakeAnything Mailbox.**`);
  return lines.join('\n');
}

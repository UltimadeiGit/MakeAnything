// How an agent is run: the same options as RED. The judge only reads, and every runner here is
// set up so that it can't do anything else.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_MODEL = 'claude-opus-5-5';

const PRESETS = {
  'claude-code': ({ model }) => ({
    argv: ['claude', '-p', '--output-format', 'json', '--tools', 'Read,Glob,Grep', '--restricted', '--strict-mcp-config', ...(model ? ['--model', model] : [])],
    stdin: true,
    parse(out) {
      const j = JSON.parse(out.trim().split('\n').filter((l) => l.startsWith('{')).pop());
      if (j.is_error) throw new Error(j.result || 'claude reported an error');
      return j.result || '';
    },
  }),
  codex: ({ model }) => ({ argv: ['codex', 'exec', '--skip-git-repo-check', '--sandbox', 'read-only', ...(model ? ['--model', model] : []), '{prompt}'] }),
  gemini: ({ model }) => ({ argv: ['gemini', '--approval-mode', 'default', ...(model ? ['--model', model] : []), '--prompt', '{prompt}'] }),
};

// On Windows, agent CLIs installed by npm are .cmd files, which only a shell can start.
export function spawnCli(argv, options) {
  if (process.platform !== 'win32') return spawn(argv[0], argv.slice(1), options);
  const quoted = argv.map((a) => `"${String(a).replace(/"/g, '""')}"`).join(' ');
  return spawn(quoted, { ...options, shell: true });
}

function run(argv, { cwd, input, env }) {
  return new Promise((resolve, reject) => {
    const child = spawnCli(argv, { cwd, env: env || process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => reject(new Error(`${argv[0]} could not be run: ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) return resolve(out);
      const failure = new Error(`${argv[0]} exited with ${code}: ${(err || out).trim().slice(-500)}`);
      failure.stdout = out;
      return reject(failure);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input || '');
  });
}

// Splits a command the way a shell would for simple quoting, so a prompt never reaches a shell.
function words(command) {
  return [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

async function anthropic(prompt, { model }) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic();
  const response = await client.beta.messages.create({
    model: model || DEFAULT_MODEL,
    max_tokens: 16000,
    output_config: { effort: 'high' },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content: prompt }],
  });
  if (response.stop_reason === 'refusal') throw new Error(`the model declined: ${response.stop_details?.explanation || response.stop_details?.category || 'no reason given'}`);
  if (response.stop_reason === 'max_tokens') throw new Error('the answer was cut off at max_tokens');
  return response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
}

// The same agents, for a task that writes files. They start with no shell unless allowed one.
const WRITERS = {
  'claude-code': ({ model, allowRun }) => ({
    argv: ['claude', '-p', '--output-format', 'json', '--permission-mode', allowRun ? 'bypassPermissions' : 'acceptEdits',
      '--tools', allowRun ? 'Read,Glob,Grep,Write,Edit,Bash' : 'Read,Glob,Grep,Write,Edit',
      ...(allowRun ? [] : ['--restricted']), '--strict-mcp-config', ...(model ? ['--model', model] : [])],
    stdin: true,
    parse: PRESETS['claude-code']({}).parse,
  }),
  codex: ({ model, allowRun }) => ({ argv: ['codex', 'exec', '--skip-git-repo-check', '--sandbox', allowRun ? 'danger-full-access' : 'workspace-write', ...(model ? ['--model', model] : []), '{prompt}'] }),
  gemini: ({ model, allowRun }) => ({ argv: ['gemini', '--approval-mode', allowRun ? 'yolo' : 'auto_edit', ...(model ? ['--model', model] : []), '--prompt', '{prompt}'] }),
};

// An agent that can't run at all won't do better on the next task, so whoever calls this should stop.
export class AgentCantRun extends Error {}

export async function runWriter(prompt, { runner = 'claude-code', command, model, allowRun, cwd }) {
  if (runner === 'anthropic') throw new AgentCantRun('The anthropic runner has no way to write files here. Use claude-code, codex, gemini or command');
  const preset = runner === 'command' ? { argv: words(command || '') } : WRITERS[runner]?.({ model, allowRun });
  if (!preset) throw new AgentCantRun(`no runner called ${runner} (claude-code, codex, gemini, command)`);
  if (!preset.argv.length) throw new AgentCantRun('The command runner needs --command');
  const uses = preset.argv.some((a) => a.includes('{prompt}'));
  const argv = preset.argv.map((a) => a.replaceAll('{prompt}', prompt));
  try {
    const out = await run(argv, { cwd, input: uses ? '' : prompt });
    return preset.parse ? preset.parse(out) : out;
  } catch (e) {
    let why = e.message;
    if (preset.parse && e.stdout) {
      try { preset.parse(e.stdout); } catch (parsed) { why = parsed.message; }
    }
    throw new AgentCantRun(why);
  }
}

// Returns the agent's text.
export async function runAgent(prompt, { runner = 'claude-code', command, model, cwd }) {
  if (runner === 'anthropic') return anthropic(prompt, { model });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-prompt-'));
  const file = path.join(dir, 'prompt.md');
  fs.writeFileSync(file, prompt);
  try {
    const preset = runner === 'command'
      ? { argv: words(command || '') }
      : PRESETS[runner]?.({ model });
    if (!preset) throw new Error(`no runner called ${runner} (anthropic, claude-code, codex, gemini, command)`);
    if (!preset.argv.length) throw new Error('the command runner needs --command');
    const usesPrompt = preset.argv.some((a) => a.includes('{prompt}') || a.includes('{prompt_file}'));
    const argv = preset.argv.map((a) => a.replaceAll('{prompt_file}', file).replaceAll('{prompt}', prompt));
    let out;
    try {
      out = await run(argv, { cwd, input: usesPrompt && !preset.stdin ? '' : prompt });
    } catch (e) {
      // An agent that says why it failed in its own output should be quoted, not its raw output.
      if (preset.parse && e.stdout) preset.parse(e.stdout);
      throw e;
    }
    return preset.parse ? preset.parse(out) : out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

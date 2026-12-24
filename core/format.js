// The file format: frontmatter, sections, bound passages and log entries.
import crypto from 'node:crypto';
import YAML from 'yaml';

export const DESIGN = 'design';

export const sha = (data) => crypto.createHash('sha256').update(data).digest('hex');
// Line endings and the whitespace around a text never count as a change.
export const clean = (text) => String(text ?? '').replace(/\r\n?/g, '\n').trim();
export const hashText = (text) => sha(clean(text));

export const toYaml = (value) => YAML.stringify(value, { lineWidth: 0, aliasDuplicateObjects: false });
export const fromYaml = (text) => YAML.parse(text);

export function parseDoc(text) {
  const norm = text.replace(/\r\n?/g, '\n');
  if (!norm.startsWith('---\n')) return { meta: {}, body: norm };
  const end = norm.indexOf('\n---', 3);
  if (end < 0) throw new Error('the frontmatter is never closed');
  const after = norm.indexOf('\n', end + 1);
  return { meta: fromYaml(norm.slice(4, end)) || {}, body: after < 0 ? '' : norm.slice(after + 1) };
}

export function writeDoc(meta, body) {
  return `---\n${toYaml(meta)}---\n${clean(body)}\n`;
}

const HEADING = /^## (.+?)\s*\{#([\w-]+)\}\s*$/;
const ENTRY = /^### (.+?)\s*\{#(e-[\w-]+)\}\s*$/;

// Lines, each with whether it is inside a code fence: a heading in a fence is not a heading.
function* lines(text) {
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    yield [line, fenced];
  }
}

export function parseSections(body) {
  const sections = [];
  const preamble = [];
  let now = null;
  for (const [line, fenced] of lines(body)) {
    const match = fenced ? null : line.match(HEADING);
    if (match) {
      now = { id: match[2], title: match[1], lines: [] };
      sections.push(now);
    } else (now ? now.lines : preamble).push(line);
  }
  return {
    preamble: clean(preamble.join('\n')),
    sections: sections.map((s) => ({ id: s.id, title: s.title, body: clean(s.lines.join('\n')) })),
  };
}

export function parseNode(text) {
  const { meta, body } = parseDoc(text);
  return { meta, ...parseSections(body) };
}

export function writeNode(node) {
  const parts = node.preamble ? [node.preamble] : [];
  for (const s of node.sections) parts.push(`## ${s.title} {#${s.id}}\n${clean(s.body)}`);
  return writeDoc(node.meta, parts.join('\n\n'));
}

// A bound passage stays inside the text it belongs to, so that edits around it can't detach it.
export function boundIn(body) {
  return [...String(body).matchAll(/<bound id="([\w-]+)">([\s\S]*?)<\/bound>/g)].map((m) => ({ id: m[1], text: m[2] }));
}
export const stripBound = (body) => String(body).replace(/<\/?bound[^>]*>/g, '');

export function logEntries(body) {
  const entries = [];
  let now = null;
  for (const [line, fenced] of lines(String(body))) {
    const match = fenced ? null : line.match(ENTRY);
    if (match) {
      now = { id: match[2], title: match[1], lines: [] };
      entries.push(now);
    } else if (now) now.lines.push(line);
    else if (line.trim()) {
      now = { id: null, title: line, lines: [] };
      entries.push(now);
    }
  }
  return entries.map((e) => ({ id: e.id, title: e.title, body: clean(e.lines.join('\n')) }));
}
export const entryHash = (entry) => hashText(`${entry.title}\n${entry.body}`);

export function fieldsOf(body) {
  const match = String(body).match(/```yaml\n([\s\S]*?)```/);
  if (!match) return {};
  return fromYaml(match[1]) || {};
}
export const writeFields = (fields) => `\`\`\`yaml\n${toYaml(fields)}\`\`\``;

export function newId(prefix, taken = () => false) {
  for (;;) {
    const id = `${prefix}-${crypto.randomBytes(3).toString('hex')}`;
    if (!taken(id)) return id;
  }
}

export function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export const FORMATS = ['text', 'fields', 'log', 'table'];
export const WRITERS = ['human', 'agent', 'any'];

// Whether a section's content is something the code has to follow. A playtest log or a
// simulation's results describe the game; they don't ask it to change.
export function affectsCode(section) {
  if (section && section.affects_code !== undefined) return !!section.affects_code;
  if (!section) return true;
  return section.format !== 'log' && section.writers !== 'agent';
}

// What code has to be reviewed against: changing this marks a node as needing sync. Binding a
// passage doesn't change what it says, so the tags don't count.
export function syncHash(node, schema) {
  const text = node.sections
    .filter((s) => affectsCode(schema[s.id]))
    .map((s) => `${s.id}\n${clean(stripBound(s.body))}`)
    .sort()
    .join('\n\n');
  return sha(text).slice(0, 12);
}

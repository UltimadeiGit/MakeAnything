// The detail panel: flags, proposals and tasks, from the Mailbox or from a node.
import { h, get, op, prose, diffView, nodeLink, toast, icon } from './lib.js';

const el = () => document.getElementById('drawer');
let current = null;

// What's open, for the agent to see.
export const currentPanel = () => current;

export function closeDrawer() {
  el().hidden = true;
  el().replaceChildren();
  current = null;
}

function frame(title, sub, body, foot) {
  el().replaceChildren(
    h('div', { class: 'drawer-head' }, h('div', { class: 'grow' }, h('h2', {}, title), sub ? h('div', { class: 'muted small' }, sub) : null), h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: closeDrawer }, icon('x'))),
    h('div', { class: 'drawer-body' }, body),
    foot ? h('div', { class: 'drawer-foot' }, foot) : null,
  );
  el().hidden = false;
}

export async function openFlag(id) {
  current = { kind: 'desync flag', id, file: `design/flags/${id}.md` };
  const f = await get(`/api/flag?id=${encodeURIComponent(id)}`);
  const note = h('input', { placeholder: 'Add a note for the agent or the record (optional)', 'aria-label': 'Note', oninput: () => { note.dataset.dirty = '1'; } });
  const editor = h('textarea', { hidden: true, value: f.passage || '', 'aria-label': 'New text for this passage' });
  const resolved = f.meta.status === 'approved';
  const who = f.meta.reported_by || {};
  const saveDesign = h('button', { class: 'primary', hidden: true, onclick: async () => {
    if (await op('changeDesign', { id, text: editor.value, note: note.value }, { done: 'The design changed, and the flag is cleared' })) closeDrawer();
  } }, 'Sign the new text');
  frame(resolved ? 'Resolved desync' : 'Desync warning', h('a', { href: nodeLink(f.node), onclick: closeDrawer }, `${f.nodeTitle || f.node}${f.sectionTitle ? ` · ${f.sectionTitle}` : ''}`), [
    h('div', { class: 'stack' }, h('h3', {}, 'What you bound'), f.passage ? h('div', { class: 'quote' }, f.passage) : h('div', { class: 'muted' }, 'This passage no longer exists.'), editor),
    h('div', { class: 'stack' }, h('h3', {}, 'Why the agent flagged it'), h('div', {}, f.why),
      h('div', { class: 'faint small' }, `Reported by ${who.runner || 'an agent'}${who.model ? ` (${who.model})` : ''}${f.meta.head ? ` at ${String(f.meta.head).slice(0, 8)}` : ''}${f.meta.branch ? ` on ${f.meta.branch}` : ''}. `, who.run ? h('a', { href: who.run, target: '_blank', rel: 'noreferrer' }, 'See the run') : null)),
    h('div', { class: 'stack' }, h('h3', {}, `The change (${(f.meta.files || []).join(', ')})`), diffView(f.diff)),
    f.meta.fix_task ? h('div', { class: 'muted small' }, `An agent was asked to fix this (${f.meta.fix_task}). Approve when the code is right again.`) : null,
    resolved ? h('div', { class: 'muted small' }, `${f.meta.outcome === 'design-changed' ? 'Design changed' : 'Approved as still true'} by ${f.meta.approved_by}.${f.meta.note ? ` "${f.meta.note}"` : ''}`) : null,
    !resolved ? note : null,
  ], resolved ? null : [
    h('button', { class: 'primary', onclick: async () => {
      if (await op('approveFlag', { id, note: note.value }, { done: 'Approved. The flag is cleared' })) closeDrawer();
    } }, 'Still true'),
    f.meta.status !== 'fix-requested' ? h('button', { onclick: async () => {
      if (await op('requestFix', { id, note: note.value }, { done: 'An agent has been asked to fix the code' })) closeDrawer();
    } }, 'Fix the code') : null,
    f.passage ? h('button', { onclick: (e) => {
      editor.hidden = false;
      editor.dataset.dirty = '1';
      saveDesign.hidden = false;
      e.target.hidden = true;
      editor.focus();
    } }, 'Change the design') : null,
    saveDesign,
  ]);
}

export async function openProposal(id) {
  current = { kind: 'proposal', id, file: `design/proposals/${id}/proposal.md` };
  const x = await get(`/api/proposal?id=${encodeURIComponent(id)}`);
  const reason = h('input', { placeholder: 'Why not? Agents read this, so they won\'t propose it again' });
  const ids = Object.keys(x.nodes);
  frame(x.meta.title, `Proposed by ${x.meta.created_by || 'an agent'}. No node changes unless you approve`, [
    x.body?.trim() ? h('div', { class: 'stack' }, h('h3', {}, 'Why'), prose(x.body)) : null,
    h('div', { class: 'stack' }, h('h3', {}, 'The new section'),
      h('div', { class: 'row wrap' }, h('b', {}, x.section.title), h('span', { class: 'chip' }, x.section.format), h('span', { class: 'chip' }, `written by ${x.section.writers}`), h('span', { class: 'chip' }, `for ${x.section.applies_to === '*' ? 'every kind' : (x.section.applies_to || []).join(', ')}`))),
    h('div', { class: 'stack' }, h('h3', {}, `What ${ids.length} node(s) would receive`),
      ids.map((nid) => h('details', { class: 'card' }, h('summary', { style: { padding: '7px 12px', cursor: 'pointer' } }, nid), h('div', { class: 'card-body' }, prose(x.nodes[nid]))))),
    x.uncovered.length ? h('div', { class: 'banner info' }, h('div', {}, `Not covered: ${x.uncovered.join(', ')}. They would have no ${x.section.title} section.`)) : null,
    x.gone.length ? h('div', { class: 'banner info' }, h('div', {}, `These were deleted since: ${x.gone.join(', ')}. They'd be skipped.`)) : null,
    reason,
  ], [
    h('button', { class: 'primary', onclick: async () => {
      if (await op('approveProposal', { id, hash: x.hash }, { done: `${x.section.title} was added to ${ids.length} node(s)` })) closeDrawer();
    } }, `Approve and apply to ${ids.length} node(s)`),
    h('button', { class: 'danger', onclick: async () => {
      if (await op('rejectProposal', { id, reason: reason.value }, { done: 'Rejected. No node changed' })) closeDrawer();
    } }, 'Reject'),
  ]);
}

export async function openCode(object) {
  const item = await get(`/api/code?object=${encodeURIComponent(object)}`);
  current = { kind: 'code to trust', id: item.label, file: item.file };
  frame(`Trust ${item.label}?`, item.why, [
    h('div', { class: 'muted' }, 'An agent can write this as easily as a person can, so it doesn\'t run until someone has read it and signed this exact content. If it changes, it needs signing again.'),
    h('pre', { class: 'code-view' }, item.text),
  ], [
    h('button', { class: 'primary', onclick: async () => {
      if (await op('trustCode', { object, hash: item.hash }, { done: 'Signed. It can run now' })) closeDrawer();
    } }, 'I\'ve read it. Trust and sign'),
  ]);
}

export async function openTask(id) {
  current = { kind: 'task', id, file: `design/tasks/${id}.md` };
  const t = await get(`/api/task?id=${encodeURIComponent(id)}`);
  const { meta, body } = t;
  const verdict = h('textarea', { placeholder: 'Your verdict. Only a person can record this' });
  const open = meta.status === 'open';
  const suggestion = meta.type === 'bind-suggestion' || meta.type === 'bound-edit';
  frame(meta.title || id, `${meta.type} · from ${meta.created_by || 'unknown'}${meta.assignee ? ` · for ${meta.assignee}` : ''}`, [
    body?.trim() ? prose(body) : null,
    (meta.about || []).length ? h('div', { class: 'row wrap small muted' }, 'About: ', meta.about.map((n) => h('a', { href: nodeLink(n), onclick: closeDrawer }, n))) : null,
    meta.type === 'bound-edit' ? h('div', { class: 'stack' }, h('h3', {}, 'New text'), h('div', { class: 'quote' }, meta.new_text)) : null,
    meta.type === 'bind-suggestion' ? h('div', { class: 'stack' }, h('h3', {}, 'Text to bind'), h('div', { class: 'quote' }, meta.text)) : null,
    meta.type === 'feel-check' && open ? h('label', { class: 'field' }, 'Verdict', verdict) : null,
    meta.verdict ? h('div', { class: 'stack' }, h('h3', {}, `Verdict from ${meta.closed_by}`), h('div', {}, meta.verdict)) : null,
  ], open ? [
    suggestion ? h('button', { class: 'primary', onclick: async () => {
      if (await op('acceptSuggestion', { id }, { done: 'Accepted and signed' })) closeDrawer();
    } }, 'Accept and sign') : null,
    meta.type === 'feel-check' ? h('button', { class: 'primary', onclick: async () => {
      if (!verdict.value.trim()) return toast('Write your verdict first', 'error');
      if (await op('closeTask', { id, verdict: verdict.value }, { done: 'Recorded and signed' })) closeDrawer();
      return null;
    } }, 'Sign verdict') : !suggestion ? h('button', { class: 'primary', onclick: async () => {
      if (await op('closeTask', { id }, { done: 'Done' })) closeDrawer();
    } }, 'Mark done') : null,
    h('button', { onclick: async () => {
      if (await op('closeTask', { id, status: 'declined' }, { done: 'Declined' })) closeDrawer();
    } }, 'Decline'),
  ] : null);
}


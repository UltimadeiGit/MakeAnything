// The floating agent window. It knows what's on screen because it's told here, with each message:
// the page, the node, selected text and unsaved drafts. The server adds what has changed since.
import { h, get, post, prose, icon, nodeLink, toast } from './lib.js';
import { currentPanel } from './drawer.js';

const KEY = 'mk.agent.window';
const MIN = { w: 320, h: 300 };

let box = null;
let launcher = null;
let list = null;
let input = null;
let strip = null;
let details = null;
let sendButton = null;
let statusEl = null;
let shellBar = null;
let data = { messages: [], running: false, turn: null, runner: '', shell: true, shellMode: 'switch' };
let open = false;
let share = true;
let selection = null;
let inWindow = false;
let recent = [];
let editCount = 0;
let routeInfo = () => ({});
let renderQueued = false;

const geometry = () => {
  try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
};

function view() {
  const r = routeInfo();
  return {
    screen: r.screen,
    node: r.node,
    graphOpen: r.graphOpen,
    panel: currentPanel(),
    selection: selection || undefined,
    drafts: drafts(),
    recent,
    share,
  };
}

function drafts() {
  const out = [];
  for (const el of document.querySelectorAll('#view [data-dirty], #drawer [data-dirty]')) {
    if (el.value?.trim()) out.push({ label: el.getAttribute('aria-label') || el.placeholder || 'a field', text: el.value });
  }
  return out;
}

// --- messages --------------------------------------------------------------------------------------

const nodeFromPath = (p) => p.match(/^design\/nodes\/[^/]+\/([^/]+)\.md$/)?.[1];

function changedList(paths) {
  if (!paths?.length) return null;
  return h('div', { class: 'msg-changed' }, h('span', { class: 'faint small' }, 'Changed'), paths.map((p) => {
    const id = nodeFromPath(p);
    const name = p.split('/').pop();
    return id ? h('a', { class: 'file-chip', href: nodeLink(id), title: p }, icon('file-pen', 12), name) : h('span', { class: 'file-chip', title: p }, icon('file-pen', 12), name);
  }));
}

const TOOL_WORDS = { Read: 'Read', Glob: 'Looked for', Grep: 'Searched for', Write: 'Wrote', Edit: 'Edited', Bash: 'Ran' };

function toolList(tools, live) {
  if (!tools?.length) return null;
  const shown = live ? tools.slice(-1) : tools;
  const body = shown.map((t) => h('div', { class: 'tool-line ellipsis', title: t.target }, `${TOOL_WORDS[t.name] || t.name} `, h('span', { class: 'mono' }, t.target)));
  if (live) return h('div', { class: 'tools' }, body);
  return h('details', { class: 'tools' }, h('summary', {}, `${tools.length} step${tools.length === 1 ? '' : 's'}`), body);
}

function errorBox(text) {
  const login = /not logged in|\/login|authentication|api key/i.test(text);
  const missing = /isn't installed/i.test(text);
  return h('div', { class: 'msg-error' }, h('b', {}, login ? 'The agent isn\'t logged in' : missing ? 'No agent to run' : 'The agent couldn\'t answer'),
    h('div', {}, login ? ['Run ', h('code', {}, 'claude login'), ' in a terminal, or choose another agent under ', h('code', {}, 'agent:'), ' in ', h('code', {}, 'design/project.yaml'), '.'] : text));
}

function agentMessage(m, live) {
  const body = h('div', { class: 'msg msg-agent' });
  if (m.text) body.append(prose(m.text));
  const tools = toolList(m.tools, live);
  if (tools) body.append(tools);
  if (live) body.append(h('div', { class: 'thinking' }, h('i'), h('i'), h('i')));
  const changed = changedList(m.changed);
  if (changed) body.append(changed);
  if (m.problems?.length) {
    body.append(h('div', { class: 'msg-error' }, h('b', {}, 'This broke the check'), m.problems.slice(0, 5).map((p) => h('div', { class: 'small' }, p))));
  }
  if (m.needsSync?.length) body.append(h('div', { class: 'faint small' }, `Committing ${m.needsSync.join(', ')} needs the code reviewed against it first.`));
  if (m.cutOff) body.append(h('div', { class: 'faint small' }, 'Stopped, because you turned its shell off'));
  else if (m.stopped) body.append(h('div', { class: 'faint small' }, 'Stopped'));
  if (m.error) body.append(errorBox(m.error));
  return body;
}

function message(m) {
  if (m.role === 'user') return h('div', { class: 'msg msg-user' }, prose(m.text));
  return agentMessage(m, false);
}

function starters() {
  const { node } = routeInfo();
  const ideas = node
    ? ['What\'s unclear or missing in this node?', 'Does the code match this?', 'What does this connect to?']
    : ['What needs my attention first?', 'Summarise what changed recently', 'What in the design is still undecided?'];
  return h('div', { class: 'starters' },
    h('div', { class: 'starters-head' }, icon('sparkles', 18), h('b', {}, 'Ask about whatever you\'re looking at')),
    h('div', { class: 'muted small' }, 'It can see your screen, selections, drafts and edits, and it can change the design. It can\'t sign, so your decisions stay yours.'),
    ideas.map((t) => h('button', { class: 'starter', onclick: () => { input.value = t; input.focus(); grow(); } }, t)));
}

function drawMessages() {
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
  const items = data.messages.map(message);
  if (data.turn) items.push(agentMessage(data.turn, true));
  if (!items.length) items.push(starters());
  list.replaceChildren(...items);
  if (atEnd) list.scrollTop = list.scrollHeight;
}

// Streaming can be many small pieces, and one redraw a frame is plenty.
function queueDraw() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    drawMessages();
  });
}

function drawControls() {
  const busy = !!data.turn;
  sendButton.replaceChildren(icon(busy ? 'square' : 'arrow-up', 15));
  sendButton.setAttribute('aria-label', busy ? 'Stop the agent' : 'Send');
  sendButton.title = busy ? 'Stop' : 'Send (Enter)';
  sendButton.classList.toggle('stop', busy);
  launcher.classList.toggle('busy', busy);
  statusEl.textContent = busy ? 'Working…' : data.runner;
}

// One click, always in sight, and says what it means. Where the switch couldn't be enforced, it isn't offered.
function drawShell() {
  if (!shellBar) return;
  const { shell, shellMode } = data;
  shellBar.className = `agent-shell ${shellMode === 'switch' && shell ? 'on' : ''}`;
  if (shellMode === 'none') {
    shellBar.replaceChildren(icon('terminal', 14), h('span', { class: 'grow' }, h('b', {}, 'No shell.'), ' This agent can only answer.'));
    return;
  }
  if (shellMode === 'command') {
    shellBar.replaceChildren(icon('terminal', 14), h('span', { class: 'grow' }, h('b', {}, 'Shell is up to your command.'), ' MakeAnything can\'t switch it off for this agent.'));
    return;
  }
  shellBar.replaceChildren(icon('terminal', 14),
    h('span', { class: 'grow' }, h('b', {}, `Shell ${shell ? 'on' : 'off'}.`), shell ? ' It can run any command on this machine.' : ' It can read and edit files, but not run anything.'),
    h('button', { class: `switch ${shell ? 'on' : ''}`, role: 'switch', 'aria-checked': shell ? 'true' : 'false', 'aria-label': 'Shell access', title: shell ? 'Turn shell access off' : 'Turn shell access on', onclick: async () => {
      try {
        await post('/api/agent/shell', { on: !data.shell });
      } catch (e) { toast(e.message, 'error'); }
    } }, h('i')));
}

// What it can see, in words, always in sight.
function drawStrip() {
  if (!strip) return;
  const r = routeInfo();
  const chips = [];
  if (!share) chips.push(h('span', { class: 'see-chip off' }, icon('eye-off', 12), 'Not sharing'));
  else {
    chips.push(h('span', { class: 'see-chip' }, icon('eye', 12), r.label || r.screen || 'Here'));
    if (selection?.text) {
      chips.push(h('span', { class: 'see-chip accent', title: selection.text }, h('span', { class: 'ellipsis' }, `“${selection.text.slice(0, 34)}${selection.text.length > 34 ? '…' : ''}”`),
        h('button', { class: 'chip-x', 'aria-label': 'Don\'t share this selection', onclick: () => { selection = null; drawStrip(); } }, icon('x', 11))));
    }
    const typed = drafts().length;
    if (typed) chips.push(h('span', { class: 'see-chip' }, `${typed} unsaved draft${typed === 1 ? '' : 's'}`));
    if (editCount) chips.push(h('span', { class: 'see-chip' }, `${editCount} file${editCount === 1 ? '' : 's'} changed`));
  }
  chips.push(h('button', { class: 'see-more', onclick: toggleDetails, 'aria-expanded': details.hidden ? 'false' : 'true' }, details.hidden ? 'What it sees' : 'Hide'));
  strip.replaceChildren(...chips);
}

async function toggleDetails() {
  if (!details.hidden) {
    details.hidden = true;
    drawStrip();
    return;
  }
  const { text } = await post('/api/agent/preview', { view: view() });
  details.replaceChildren(
    h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: share, onchange: (e) => { share = e.target.checked; details.hidden = true; drawStrip(); } }), 'Share what I\'m doing with each message'),
    h('pre', {}, text));
  details.hidden = false;
  drawStrip();
}

// --- sending ---------------------------------------------------------------------------------------

async function send() {
  if (data.turn) {
    await post('/api/agent/stop');
    return;
  }
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  grow();
  details.hidden = true;
  try {
    list.scrollTop = list.scrollHeight;
    await post('/api/agent/send', { text, view: view() });
    selection = null;
    drawStrip();
  } catch (e) {
    input.value = text;
    toast(e.message, 'error');
  }
}

function grow() {
  input.style.height = 'auto';
  input.style.height = `${Math.min(140, input.scrollHeight + 2)}px`;
}

// --- the window ------------------------------------------------------------------------------------

function clampTo(g) {
  const w = Math.max(MIN.w, Math.min(g.w, innerWidth - 16));
  const hh = Math.max(MIN.h, Math.min(g.h, innerHeight - 16));
  return { w, h: hh, x: Math.max(8, Math.min(g.x, innerWidth - w - 8)), y: Math.max(8, Math.min(g.y, innerHeight - hh - 8)) };
}

function setGeometry(g) {
  const c = clampTo(g);
  Object.assign(box.style, { left: `${c.x}px`, top: `${c.y}px`, width: `${c.w}px`, height: `${c.h}px` });
  return c;
}

function initial() {
  const held = geometry();
  const w = held.w || 400;
  const hh = held.h || Math.min(560, innerHeight - 40);
  return { w, h: hh, x: held.x ?? innerWidth - w - 20, y: held.y ?? innerHeight - hh - 20 };
}

function dragger(handle, change) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault();
    const r = box.getBoundingClientRect();
    const from = { px: e.clientX, py: e.clientY, x: r.left, y: r.top, w: r.width, h: r.height };
    handle.setPointerCapture(e.pointerId);
    box.classList.add('moving');
    const move = (ev) => setGeometry(change(from, ev.clientX - from.px, ev.clientY - from.py));
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      box.classList.remove('moving');
      const now = box.getBoundingClientRect();
      localStorage.setItem(KEY, JSON.stringify({ x: now.left, y: now.top, w: now.width, h: now.height, open }));
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
}

function setOpen(next, { focus = true } = {}) {
  open = next;
  box.hidden = !open;
  launcher.hidden = open;
  localStorage.setItem(KEY, JSON.stringify({ ...geometry(), open }));
  if (open) {
    setGeometry(initial());
    drawMessages();
    drawStrip();
    list.scrollTop = list.scrollHeight;
    refreshEdits();
    if (focus) input.focus();
  }
}

async function refreshEdits() {
  if (!open) return;
  try {
    editCount = (await get('/api/agent/edits')).files;
    drawStrip();
  } catch { /* the next change tries again */ }
}

export const agent = {
  mount(info) {
    routeInfo = info;
    list = h('div', { class: 'agent-list', 'aria-live': 'polite' });
    strip = h('div', { class: 'agent-strip' });
    details = h('div', { class: 'agent-details', hidden: true });
    input = h('textarea', { rows: 1, placeholder: 'Ask the agent…', 'aria-label': 'Message the agent', oninput: grow, onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        send();
      }
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    } });
    sendButton = h('button', { class: 'agent-send', onclick: send });
    statusEl = h('span', { class: 'agent-status' });
    const head = h('div', { class: 'agent-head' },
      h('div', { class: 'row' }, icon('sparkles', 15), h('b', {}, 'Agent'), statusEl),
      h('div', { class: 'row', style: { gap: '2px' } },
        h('button', { class: 'icon-button', title: 'New chat', 'aria-label': 'New chat', onclick: async () => {
          try { await post('/api/agent/clear'); } catch (e) { toast(e.message, 'error'); }
        } }, icon('rotate-ccw', 14)),
        h('button', { class: 'icon-button', title: 'Minimise (Ctrl+J)', 'aria-label': 'Minimise', onclick: () => setOpen(false) }, icon('minus', 15))));
    const nw = h('div', { class: 'agent-grip nw' });
    const se = h('div', { class: 'agent-grip se' });
    shellBar = h('div', { class: 'agent-shell' });
    box = h('aside', { class: 'agent-window', hidden: true, 'aria-label': 'Agent' }, head, shellBar, list, details,
      h('div', { class: 'agent-compose' }, strip, h('div', { class: 'agent-input' }, input, sendButton)), nw, se);
    launcher = h('button', { class: 'agent-launcher', onclick: () => setOpen(true), title: 'Ask the agent (Ctrl+J)' }, icon('sparkles', 16), 'Ask agent', h('kbd', {}, 'Ctrl J'));
    document.body.append(box, launcher);
    dragger(head, (f, dx, dy) => ({ x: f.x + dx, y: f.y + dy, w: f.w, h: f.h }));
    dragger(nw, (f, dx, dy) => ({ x: f.x + dx, y: f.y + dy, w: f.w - dx, h: f.h - dy }));
    dragger(se, (f, dx, dy) => ({ x: f.x, y: f.y, w: f.w + dx, h: f.h + dy }));
    window.addEventListener('resize', () => { if (open) setGeometry(initial()); });
    window.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setOpen(!open);
      }
    });

    // What's selected stays shared while you click into this window to ask about it.
    document.addEventListener('pointerdown', (e) => { inWindow = box.contains(e.target); }, true);
    document.addEventListener('selectionchange', () => {
      if (inWindow || box.contains(document.activeElement)) return;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        if (selection) {
          selection = null;
          drawStrip();
        }
        return;
      }
      const at = sel.anchorNode?.parentElement;
      if (!at?.closest('#view, #drawer')) return;
      const text = sel.toString().trim();
      if (!text) return;
      selection = { text, where: at.closest('[data-section]')?.querySelector('h2')?.textContent };
      drawStrip();
    });
    document.addEventListener('input', (e) => { if (e.target.closest?.('#view, #drawer')) drawStrip(); });

    drawControls();
    get('/api/agent').then((state_) => {
      data = state_;
      drawControls();
      drawShell();
      if (geometry().open) setOpen(true, { focus: false });
    });
  },

  // From the server, as it happens.
  event(e) {
    if (e.type === 'started') {
      data.messages.push(e.message);
      data.turn = e.turn;
    } else if (e.type === 'text' && data.turn) data.turn.text += e.text;
    else if (e.type === 'tool' && data.turn) data.turn.tools.push(e.tool);
    else if (e.type === 'changed' && data.turn) data.turn.changed.push(e.path);
    else if (e.type === 'finished') {
      data.messages.push(e.message);
      data.turn = null;
      if (!open) launcher.classList.add('news');
      refreshEdits();
    } else if (e.type === 'cleared') data = { ...data, messages: [], turn: null };
    else if (e.type === 'shell') {
      data.shell = e.on;
      drawShell();
    }
    drawControls();
    if (open) queueDraw();
  },

  routeChanged(label) {
    if (label && recent.at(-1) !== label) recent = [...recent, label].slice(-5);
    drawStrip();
  },

  filesChanged() {
    refreshEdits();
  },

  // Opened from somewhere that has just selected something to ask about.
  ask(text) {
    if (text) selection = { ...selection, text: text.text, where: text.where };
    setOpen(true);
    launcher.classList.remove('news');
    drawStrip();
  },
};

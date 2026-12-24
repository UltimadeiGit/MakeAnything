import { h, get, state, op, act, post, prose, locate, renderAsset, classChip, askUpload, pickFile, dropTarget, nodeLink, writerLabel, toast, showModal, closeModal, upload, icon, assetUrl, prefs, kindColor } from '../lib.js';
import { openFlag, openProposal, openTask } from '../drawer.js';
import { agent } from '../agent.js';

let floating = null;
let last = '';
const clearFloating = () => {
  floating?.remove();
  floating = null;
};

// The plus button's menu: what this kind supports, then what could be enabled, then something new.
function addMenu(n, anchor) {
  clearFloating();
  const { sections, kinds } = state.data;
  const kind = n.meta.kind;
  const has = new Set(n.sections.map((s) => s.id));
  const pendingIds = new Set(n.pending.map((x) => x.section.id));
  const search = h('input', { placeholder: 'Find or name a section…', 'aria-label': 'Find a section' });
  const list = h('div');
  const add = async (s) => {
    clearFloating();
    await op('addSection', { id: n.id, section: s.id });
    state.rerender();
  };
  const enable = async (s) => {
    clearFloating();
    const next = { ...s, applies_to: [...new Set([...(s.applies_to || []), kind])] };
    if (await op('saveSection', { section: next })) await add(next);
  };
  const kindTitle = kinds.find((k) => k.id === kind)?.title || kind;
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const match = (s) => !q || s.title.toLowerCase().includes(q);
    const here = sections.filter((s) => (s.applies_to === '*' || (s.applies_to || []).includes(kind)) && !has.has(s.id) && !pendingIds.has(s.id) && match(s) && s.writers !== 'agent');
    const elsewhere = sections.filter((s) => s.applies_to !== '*' && !(s.applies_to || []).includes(kind) && !has.has(s.id) && match(s));
    list.replaceChildren(
      ...here.map((s) => h('button', { class: 'menu-item', onclick: () => add(s) }, h('span', {}, s.title, s.description ? h('small', {}, s.description) : null), h('span', { class: 'chip' }, writerLabel[s.writers]))),
      ...(!here.length && !elsewhere.length && !q ? [h('div', { class: 'menu-group', style: { textTransform: 'none' } }, 'Every section for this kind is already here')] : []),
      ...(elsewhere.length ? [h('div', { class: 'menu-group' }, `Not enabled for ${kindTitle}`)] : []),
      ...elsewhere.map((s) => h('button', { class: 'menu-item', onclick: () => enable(s) }, h('span', {}, s.title, h('small', {}, `On ${(s.applies_to || []).join(', ') || 'nothing yet'}`)), h('span', { class: 'chip ok' }, '+ enable'))),
      h('div', { class: 'menu-sep' }),
      h('button', { class: 'menu-item menu-new', onclick: () => {
        clearFloating();
        location.hash = `#/schema/new?name=${encodeURIComponent(search.value.trim())}&kind=${encodeURIComponent(kind)}&node=${encodeURIComponent(n.id)}`;
      } }, q ? `Make new section "${search.value.trim()}"…` : 'Make new section…'),
    );
  };
  search.addEventListener('input', draw);
  draw();
  const menu = h('div', { class: 'menu', onclick: (e) => e.stopPropagation() }, search, list);
  menu.style.top = '100%';
  menu.style.left = '0';
  anchor.parentElement.append(menu);
  floating = menu;
  search.focus();
  setTimeout(() => document.addEventListener('click', clearFloating, { once: true }));
}

// Select text in a section, and a small button offers to bind it.
function watchSelection(container, n, section, raw) {
  container.addEventListener('mouseup', () => setTimeout(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !container.contains(sel.anchorNode) || !container.contains(sel.focusNode)) return;
    const text = sel.toString().trim();
    if (text.length < 3) return;
    const source = locate(raw, text);
    if (!source) return;
    const box = sel.getRangeAt(0).getBoundingClientRect();
    clearFloating();
    floating = h('div', { class: 'select-pop', style: { left: `${Math.max(8, box.left)}px`, top: `${Math.max(8, box.top - 42)}px` }, onmousedown: (e) => e.preventDefault() },
      h('button', { class: 'primary small', onclick: async () => {
        clearFloating();
        await op('bind', { id: n.id, section: section.id, text: source }, { done: 'Bound. Code changes that could break this are now flagged' });
        window.getSelection()?.removeAllRanges();
        state.rerender();
      } }, icon('link', 13), 'Bind to code'),
      h('button', { class: 'small', onclick: () => {
        clearFloating();
        agent.ask({ text, where: section.title });
      } }, icon('sparkles', 13), 'Ask agent'));
    document.body.append(floating);
  }));
  container.addEventListener('mousedown', clearFloating);
}

function bindingPop(mark, n, flagsByBinding) {
  const id = mark.dataset.binding;
  const flag = flagsByBinding.get(id);
  if (flag) return openFlag(flag.id);
  const box = mark.getBoundingClientRect();
  clearFloating();
  floating = h('div', { class: 'select-pop', style: { left: `${box.left}px`, top: `${Math.max(8, box.top - 42)}px` }, onmousedown: (e) => e.stopPropagation() },
    h('div', { class: 'row' }, h('span', { class: 'small muted' }, 'Bound to code'),
      h('button', { class: 'small', onclick: async () => {
        clearFloating();
        await op('unbind', { id: n.id, binding: id }, { done: 'Unbound' });
        state.rerender();
      } }, 'Turn off')));
  document.body.append(floating);
  setTimeout(() => document.addEventListener('mousedown', clearFloating, { once: true }));
  return null;
}

function textBody(n, section, flagged, flagsByBinding) {
  const view = prose(section.body, { flagged });
  if (!section.body) view.append(h('div', { class: 'faint' }, 'Empty'));
  view.addEventListener('click', (e) => {
    const mark = e.target.closest?.('mark.bound');
    if (mark && window.getSelection().isCollapsed) bindingPop(mark, n, flagsByBinding);
  });
  view.addEventListener('keydown', (e) => {
    const mark = e.target.closest?.('mark.bound');
    if (mark && e.key === 'Enter') bindingPop(mark, n, flagsByBinding);
  });
  watchSelection(view, n, section, section.body);
  return view;
}

function editBody(n, section, holder, restore) {
  const area = h('textarea', { value: section.body, rows: Math.min(18, section.body.split('\n').length + 3), 'aria-label': `Edit ${section.title}`, oninput: () => { area.dataset.dirty = '1'; } });
  area.dataset.dirty = '1';
  const hasBound = section.body.includes('<bound');
  holder.replaceChildren(area, hasBound ? h('div', { class: 'faint small', style: { margin: '4px 0' } }, 'Changing text inside <bound> tags re-signs that promise with your key.') : null,
    h('div', { class: 'row', style: { marginTop: '6px' } },
      h('button', { class: 'primary small', onclick: async () => {
        if (await op('setSection', { id: n.id, section: section.id, body: area.value, base: section.body })) state.rerender();
      } }, 'Save'), h('button', { class: 'small', onclick: restore }, 'Cancel')));
  area.focus();
}

function fieldsBody(n, section, schema) {
  const match = section.body.match(/```yaml\n([\s\S]*?)```/);
  const current = {};
  for (const line of (match ? match[1] : '').split('\n')) {
    const m = line.match(/^([\w-]+):\s*(.*)$/);
    if (m) current[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  const names = (schema?.fields || []).map((f) => f.name);
  for (const k of Object.keys(current)) if (!names.includes(k)) names.push(k);
  const inputs = {};
  const rows = names.map((name) => {
    const f = schema?.fields?.find((x) => x.name === name) || {};
    const real = n.values[name];
    const differs = real && String(real.value ?? '') !== String(current[name] === 'null' ? '' : current[name] ?? '');
    const input = h('input', { value: current[name] === 'null' ? '' : current[name] ?? '', 'aria-label': name, type: f.type === 'number' ? 'number' : 'text', step: 'any', oninput: () => { input.dataset.dirty = '1'; save.hidden = false; } });
    inputs[name] = { input, type: f.type };
    return [h('label', { class: 'small muted' }, name, f.bound ? [' ', h('span', { class: 'chip', title: 'Compared with the code' }, 'bound')] : null),
      h('div', { class: 'row' }, input, real ? h('span', { class: `code-value ${differs ? 'differs' : 'match'}`, title: `From ${real.from}` }, differs ? `Code says ${real.value}` : real.from) : null)];
  });
  const save = h('button', { class: 'primary small', hidden: true, onclick: async () => {
    const fields = {};
    for (const [name, { input, type }] of Object.entries(inputs)) fields[name] = input.value === '' ? null : type === 'number' ? Number(input.value) : input.value;
    if (await op('setFields', { id: n.id, section: section.id, fields })) state.rerender();
  } }, 'Save');
  return h('div', {}, h('div', { class: 'fields' }, rows), h('div', { style: { marginTop: '8px' } }, save));
}

function logBody(n, section, schema) {
  const entries = [];
  let now = null;
  for (const line of section.body.split('\n')) {
    const m = line.match(/^### (.+?)\s*\{#(e-[\w-]+)\}\s*$/);
    if (m) {
      now = { title: m[1], id: m[2], lines: [] };
      entries.push(now);
    } else if (now) now.lines.push(line);
  }
  const area = h('textarea', { rows: 3, placeholder: 'Add an entry…', 'aria-label': `Add to ${section.title}`, oninput: () => { if (area.value) area.dataset.dirty = '1'; else delete area.dataset.dirty; } });
  return h('div', {},
    entries.map((e) => h('div', { class: 'entry' }, h('div', { class: 'entry-title' }, e.title), prose(e.lines.join('\n')))),
    !entries.length ? h('div', { class: 'faint', style: { marginBottom: '8px' } }, 'No entries yet') : null,
    schema?.writers === 'agent' ? null : h('div', { class: 'stack' }, area, h('div', {}, h('button', { class: 'small', onclick: async () => {
      if (!area.value.trim()) return;
      if (await op('addEntry', { id: n.id, section: section.id, body: area.value })) {
        delete area.dataset.dirty;
        state.rerender();
      }
    } }, schema?.writers === 'human' ? 'Sign and add' : 'Add'))));
}

function sectionCard(n, section, flagged, flagsByBinding) {
  const schema = state.data.sections.find((s) => s.id === section.id);
  const format = schema?.format || 'text';
  const holder = h('div', { class: 'card-body' });
  const draw = () => {
    if (format === 'fields') holder.replaceChildren(fieldsBody(n, section, schema));
    else if (format === 'log') holder.replaceChildren(logBody(n, section, schema));
    else holder.replaceChildren(textBody(n, section, flagged, flagsByBinding));
  };
  draw();
  const editable = format !== 'log' && format !== 'fields' && schema?.writers !== 'agent';
  return h('section', { class: 'card section-card', 'data-section': section.id },
    h('div', { class: 'card-head' },
      h('div', { class: 'row wrap' }, h('h2', {}, section.title),
        schema?.writers === 'human' ? h('span', { class: 'chip', title: 'Signed. Agents can\'t write this' }, icon('lock', 10), 'people only') : null,
        schema?.writers === 'agent' ? h('span', { class: 'chip' }, 'agent evidence') : null,
        !schema ? h('span', { class: 'chip danger', title: 'This section isn\'t in the schema any more. Its content is kept' }, 'orphaned') : null),
      h('div', { class: 'row actions', style: { gap: '1px' } },
        editable ? h('button', { class: 'icon-button', title: 'Edit', 'aria-label': `Edit ${section.title}`, onclick: () => editBody(n, section, holder, draw) }, icon('pencil', 14)) : null,
        h('button', { class: 'icon-button', 'aria-label': `Remove ${section.title}`, title: 'Remove from this node', onclick: () => {
          showModal(h('h2', {}, `Remove ${section.title} from ${n.meta.title}?`), h('p', {}, 'What it says stays in git history, and you can add the section back.'),
            h('div', { class: 'row' }, h('button', { class: 'danger', onclick: async () => {
              closeModal();
              if (await op('removeSection', { id: n.id, section: section.id })) state.rerender();
            } }, 'Remove'), h('button', { onclick: closeModal }, 'Cancel')));
        } }, icon('x', 14)))),
    holder);
}

function pendingCard(x) {
  return h('section', { class: 'card section-card pending' },
    h('div', { class: 'card-head' }, h('div', { class: 'row wrap' }, h('h2', {}, x.section.title), h('span', { class: 'chip pending' }, 'Pending'), h('span', { class: 'faint small' }, `proposed by ${x.created_by || 'an agent'}, not on this node yet`)),
      h('button', { class: 'small', onclick: () => openProposal(x.id) }, 'Review')),
    h('div', { class: 'card-body' }, prose(x.body)));
}

function slotCard(n, slot, assets) {
  const { name, held, target } = slot;
  const asset = assets.find((a) => a.slot === name);
  const isStrip = asset?.handler === 'sprite-strip';
  const onFile = (file) => askUpload(n.id, name, file, { target, isStrip, currentWidth: asset?.meta?.width });
  const art = asset ? dropTarget(renderAsset(asset, h('div', { class: 'slot-art' })), onFile)
    : held?.none ? h('div', { class: 'slot-missing' }, 'Deliberately has no art')
      : dropTarget(h('div', { class: 'slot-missing' }, `Nothing yet. Drop a file here, or upload`), onFile);
  const question = held?.class === 'placeholder' && n.issues.some((i) => i.message.startsWith(`${target} has changed`));
  return h('div', { class: 'card' }, h('div', { class: 'card-body' },
    h('div', { class: 'row spread', style: { marginBottom: '6px' } }, h('h2', {}, name), asset ? classChip(asset.class) : h('span', { class: 'chip danger' }, 'needed')),
    art,
    asset ? h('div', { class: 'row spread small', style: { marginBottom: '6px' } },
      h('label', { class: 'row muted' }, 'Origin', h('select', { 'aria-label': `Origin of ${name}`, onchange: (e) => act(() => post('/api/asset/origin', { node: n.id, slot: name, origin: e.target.value }), { done: 'Origin updated' }) },
        [['human', 'person'], ['ai', 'AI'], ['unknown', 'unknown']].map(([v, t]) => h('option', { value: v, selected: asset.origin === v }, t)))),
      isStrip && asset.meta ? h('span', { class: 'faint' }, `${asset.meta.frames} frame${asset.meta.frames === 1 ? '' : 's'}, ${asset.meta.width}px`) : null) : null,
    target ? h('div', { class: 'path', style: { marginBottom: '8px' } }, target) : null,
    question ? h('div', { class: 'stack', style: { marginBottom: '8px' } }, h('div', { class: 'small' }, 'This file changed outside MakeAnything. Is it now the real asset?'),
      h('div', { class: 'row' }, h('button', { class: 'small primary', onclick: () => act(() => post('/api/asset/accept-placeholder', { node: n.id, slot: name, origin: 'unknown' }), { done: 'It\'s now the real asset' }) }, 'Yes, it\'s real'),
        h('button', { class: 'small', onclick: () => act(() => post('/api/asset/redeploy-placeholder', { node: n.id, slot: name }), { done: 'The placeholder is back' }) }, 'No, restore'))) : null,
    h('button', { class: 'small', onclick: () => pickFile(onFile) }, asset ? 'Replace' : 'Upload')));
}

function library(n, assets) {
  const items = assets.filter((a) => a.class === 'design-only');
  return h('div', { class: 'card' }, h('div', { class: 'card-body stack' },
    h('div', { class: 'row spread' }, h('h2', {}, 'Design library'), classChip('design-only')),
    items.map((a) => {
      const slots = n.slots.map((s) => s.name);
      return h('div', { class: 'row' }, h('div', { class: 'asset-thumb' }, /\.(png|jpe?g|gif|webp)$/i.test(a.path) ? h('img', { src: assetUrl(a), alt: '' }) : null),
        h('div', { class: 'grow path ellipsis', title: a.path }, a.path.split('/').pop()),
        slots.length ? h('button', { class: 'small', title: `Use this as the game's ${slots[0]}`, onclick: () => act(() => post('/api/asset/promote', { node: n.id, slot: slots[0], path: a.path }), { done: `It's now the real ${slots[0]}` }) }, 'Use') : null);
    }),
    !items.length ? h('div', { class: 'faint small' }, 'Components and old versions. Never reaches the game.') : null,
    h('div', {}, h('button', { class: 'small', onclick: () => pickFile((file) => act(() => upload(`/api/upload?node=${encodeURIComponent(n.id)}&class=design-only&origin=unknown&name=${encodeURIComponent(file.name)}`, file), { done: `${file.name} is in the library` })) }, 'Add a file'))));
}

function linksCard(n) {
  const d = state.data;
  const types = Object.keys(d.linkTypes);
  const title = (id) => d.nodes.find((x) => x.id === id)?.title || id;
  const links = n.meta.links || [];
  return h('div', { class: 'card' }, h('div', { class: 'card-body stack' }, h('h2', {}, 'Links'),
    links.map((l, i) => h('div', { class: 'link-row small' }, h('span', { class: 'grow' }, h('span', { class: 'muted' }, `${d.linkTypes[l.type]?.title || l.type} `), h('a', { href: nodeLink(l.to) }, title(l.to)), l.weight !== undefined ? ` (${l.weight})` : ''),
      h('button', { class: 'icon-button', 'aria-label': `Remove the link to ${title(l.to)}`, onclick: async () => {
        if (await op('updateNode', { id: n.id, links: links.filter((_, j) => j !== i) })) state.rerender();
      } }, icon('x', 13)))),
    n.incoming.length ? h('div', { class: 'small muted' }, 'From: ', n.incoming.slice(0, 24).map((x, i) => [i ? ', ' : '', h('a', { href: nodeLink(x.id) }, x.title || x.id)])) : null,
    h('button', { class: 'small', style: { alignSelf: 'flex-start' }, onclick: () => {
      const to = h('input', { list: 'all-nodes', placeholder: 'Node', required: true, 'aria-label': 'Link to' });
      const type = h('select', { 'aria-label': 'Type of link' }, types.map((t) => h('option', { value: t }, d.linkTypes[t].title || t)));
      showModal(h('form', { class: 'stack big', onsubmit: async (e) => {
        e.preventDefault();
        const target = d.nodes.find((x) => x.id === to.value || x.title === to.value);
        if (!target) return toast('No node has that name', 'error');
        closeModal();
        if (await op('updateNode', { id: n.id, links: [...links, { to: target.id, type: type.value }] })) state.rerender();
        return null;
      } }, h('h2', {}, `Link ${n.meta.title} to…`), h('datalist', { id: 'all-nodes' }, d.nodes.map((x) => h('option', { value: x.title }))),
      h('label', { class: 'field' }, 'Type', type), h('label', { class: 'field' }, 'Node', to),
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Link'), h('button', { type: 'button', onclick: closeModal }, 'Cancel'))));
    } }, 'Add a link')));
}

function tasksCard(n) {
  const open = n.tasks.filter((t) => t.meta.status === 'open');
  return h('div', { class: 'card' }, h('div', { class: 'card-body stack' },
    h('h2', {}, 'Tasks'),
    open.map((t) => h('button', { class: 'menu-item', onclick: () => openTask(t.id) }, h('span', { class: 'small' }, t.meta.title), h('span', { class: 'chip' }, t.meta.assignee === 'agent' ? 'agent' : t.meta.type))),
    !open.length ? h('div', { class: 'faint small' }, 'Nothing open') : null,
    h('button', { class: 'small', style: { alignSelf: 'flex-start' }, onclick: () => {
      const title = h('input', { required: true, 'aria-label': 'Task' });
      const who = h('select', { 'aria-label': 'For whom' }, h('option', { value: 'agent' }, 'An agent'), h('option', { value: 'humans' }, 'A person'));
      showModal(h('form', { class: 'stack big', onsubmit: async (e) => {
        e.preventDefault();
        closeModal();
        if (await op('createTask', { title: title.value, type: who.value === 'agent' ? 'code' : 'decision', assignee: who.value, about: [n.id] })) state.rerender();
      } }, h('h2', {}, 'New task'), h('label', { class: 'field' }, 'What needs doing', title), h('label', { class: 'field' }, 'For', who),
      h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Add'), h('button', { type: 'button', onclick: closeModal }, 'Cancel'))));
    } }, 'Add a task')));
}

export default {
  // Nothing on this node changed, so don't disturb it: its sprites would restart.
  async refresh(_, route) {
    try {
      return JSON.stringify(await get(`/api/node?id=${encodeURIComponent(route.arg)}`)) === last;
    } catch {
      return false;
    }
  },
  async render(route) {
    clearFloating();
    let n;
    try {
      n = await get(`/api/node?id=${encodeURIComponent(route.arg)}`);
    } catch (e) {
      return h('div', { class: 'page narrow' }, h('h1', {}, 'Not found'), h('p', { class: 'muted' }, e.message));
    }
    const d = state.data;
    const kind = d.kinds.find((k) => k.id === n.meta.kind);
    const openFlags = n.flags.filter((f) => f.meta.status !== 'approved');
    const flagsByBinding = new Map(openFlags.map((f) => [f.meta.binding.split('#')[1], f]));
    const flagged = new Set(flagsByBinding.keys());
    const locked = (n.meta.locked || []).includes('*');
    const addButton = h('button', { onclick: (e) => { e.stopPropagation(); addMenu(n, addButton); } }, icon('plus', 14), 'Add section');
    const needsSync = n.meta.status === 'live' && n.mode === 'design-led' && !n.synced;
    last = JSON.stringify(n);
    const split = prefs.graphOpen && innerWidth >= 1000;
    return h('div', { class: 'page' },
      h('div', { class: 'node-head' }, h('div', { class: 'row spread', style: { alignItems: 'flex-start', gap: '14px' } }, h('div', { class: 'grow' },
        h('div', { class: 'node-crumb' }, h('span', { class: 'kind-dot', style: { background: kindColor(n.meta.kind) } }), h('span', {}, kind?.title || n.meta.kind), h('span', { class: 'path ellipsis', title: n.file }, n.file)),
        h('h1', {}, n.meta.title || n.id)),
      h('div', { class: 'row', style: { flex: 'none', gap: '5px' } },
        h('select', { 'aria-label': 'Status', onchange: async (e) => { if (await op('updateNode', { id: n.id, status: e.target.value })) state.rerender(); } }, ['draft', 'live', 'deprecated'].map((s) => h('option', { value: s, selected: n.meta.status === s }, s))),
        h('button', { class: locked ? '' : 'icon-button', title: locked ? 'Only a person can change this node. Click to unlock' : 'Lock this node against agents\' edits', 'aria-label': locked ? 'Unlock' : 'Lock', onclick: async () => {
          if (await op(locked ? 'unlock' : 'lock', { id: n.id }, { done: locked ? 'Unlocked' : 'Locked' })) state.rerender();
        } }, icon(locked ? 'lock' : 'lock-open', 15), locked ? 'Locked' : null),
        d.project.syncCommand && n.tasks.some((t) => t.meta.status === 'open' && t.meta.assignee === 'agent') ? h('button', { onclick: async () => {
          const run = await act(() => post('/api/sync', { node: n.id }), { done: 'The agent has started' });
          if (run) toast(`Running: ${run.command}`);
        } }, icon('refresh-cw', 14), 'Sync') : null,
        innerWidth >= 1000 ? h('button', { class: 'icon-button', title: split ? 'Hide the graph' : 'Show the graph beside this node', 'aria-label': split ? 'Hide the graph' : 'Show the graph', 'aria-pressed': split ? 'true' : 'false', onclick: () => { prefs.set('graphOpen', !split); state.rearrange(); } }, icon(split ? 'panel-left' : 'share-2', 16)) : null,
        split ? h('a', { class: 'button icon-button', href: '#/graph', title: 'Close this node', 'aria-label': 'Close this node' }, icon('x', 16)) : null))),
      openFlags.map((f) => h('div', { class: 'banner' }, h('div', { class: 'banner-text' }, icon('triangle-alert', 16), h('div', {}, h('b', {}, 'Desync. '), f.why)), h('button', { onclick: () => openFlag(f.id) }, 'Details'))),
      needsSync ? h('div', { class: 'banner info' }, h('div', { class: 'banner-text' }, icon('hammer', 16), h('div', {}, 'This changed, and the code hasn\'t been reviewed against it yet. An agent has a task for it.'))) : null,
      h('div', { class: 'node-layout' },
        h('div', {},
          n.sections.map((s) => sectionCard(n, s, flagged, flagsByBinding)),
          n.pending.map(pendingCard),
          !n.sections.length && !n.pending.length ? h('div', { class: 'empty', style: { marginBottom: '12px' } }, 'Nothing here yet.') : null,
          h('div', { class: 'row wrap', style: { position: 'relative' } }, addButton, h('span', { class: 'faint small' }, 'Select text in a section to bind it to the code, or to ask the agent about it.'))),
        h('aside', { class: 'rail' },
          n.slots.map((s) => slotCard(n, s, n.assets)),
          library(n, n.assets),
          linksCard(n),
          tasksCard(n),
          (n.meta.code || []).length ? h('div', { class: 'card' }, h('div', { class: 'card-body stack' }, h('h2', {}, 'Code'), n.meta.code.map((c) => h('div', { class: 'path' }, c)))) : null)));
  },
};

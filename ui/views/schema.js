// The Schema window: sections against kinds in a grid, and an editor for each.
import { h, state, op, act, toast, post, writerLabel, icon } from '../lib.js';

const ui = { editing: null, draft: null, ret: null };

const blankSection = (name, kind) => ({ title: name || '', format: 'text', writers: 'any', applies_to: kind ? [kind] : [], required_for: [], fields: [], description: '' });

const appliesTo = (s, kind) => s.applies_to === '*' || (s.applies_to || []).includes(kind);
const requiredFor = (s, kind) => (s.required_for || []).includes(kind);

async function saveGrid(section, kind, next) {
  const list = section.applies_to === '*' ? state.data.kinds.map((k) => k.id) : [...(section.applies_to || [])];
  const required = [...(section.required_for || [])];
  const without = (a) => a.filter((x) => x !== kind);
  const out = { ...section };
  if (next === 'off') {
    out.applies_to = without(list);
    out.required_for = without(required);
  } else if (next === 'on') {
    out.applies_to = [...new Set([...list, kind])];
    out.required_for = without(required);
  } else {
    out.applies_to = [...new Set([...list, kind])];
    out.required_for = [...new Set([...required, kind])];
  }
  await op('saveSection', { section: out }, { done: next === 'required' ? `${section.title} was added to every ${kind}` : undefined });
  state.rerender();
}

function grid() {
  const { sections, kinds } = state.data;
  if (!kinds.length) return h('div', { class: 'empty' }, 'Add a kind to start.');
  return h('div', { class: 'card', style: { overflow: 'auto' } }, h('table', { class: 'grid-table' },
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Section'), kinds.map((k) => h('th', { scope: 'col' }, h('button', { class: 'section-link', style: { color: 'var(--muted)' }, onclick: () => { ui.editing = { kind: k.id }; ui.draft = structuredClone(k); state.rerender(); } }, k.title))))),
    h('tbody', {}, sections.map((s) => h('tr', {},
      h('td', {}, h('button', { class: 'section-link', onclick: () => { ui.editing = { section: s.id }; ui.draft = structuredClone(s); state.rerender(); } }, s.title), ' ', h('span', { class: 'chip', title: 'Who can write it' }, writerLabel[s.writers] || s.writers), ' ', h('span', { class: 'faint small' }, s.format)),
      kinds.map((k) => {
        const now = requiredFor(s, k.id) ? 'required' : appliesTo(s, k.id) ? 'on' : 'off';
        const next = { off: 'on', on: 'required', required: 'off' }[now];
        return h('td', {}, h('button', { class: `cell-toggle ${now === 'off' ? '' : now}`, title: `${s.title} on ${k.title}: ${now}. Click for ${next}`, 'aria-label': `${s.title} on ${k.title}: ${now}`, onclick: () => saveGrid(s, k.id, next) }, now === 'off' ? '—' : now === 'on' ? 'available' : 'required'));
      }))))));
}

function chooser(options, value, onChange) {
  const box = h('div', { class: 'chooser' });
  const draw = () => box.replaceChildren(...options.map((o) => h('button', { type: 'button', class: value.includes(o.id) ? 'on' : '', 'aria-pressed': value.includes(o.id) ? 'true' : 'false', onclick: () => {
    value = value.includes(o.id) ? value.filter((x) => x !== o.id) : [...value, o.id];
    onChange(value);
    draw();
  } }, o.title)));
  draw();
  return box;
}

function sectionEditor() {
  const s = ui.draft;
  const isNew = !ui.editing.section;
  const { kinds } = state.data;
  const markDirty = (e) => { e.target.closest('.card').dataset.dirty = '1'; };
  const fieldsBox = h('div', { class: 'stack' });
  const drawFields = () => {
    fieldsBox.replaceChildren(
      h('div', { class: 'muted small' }, 'Fields'),
      ...(s.fields || []).map((f, i) => h('div', { class: 'field-row' },
        h('input', { value: f.name, placeholder: 'name', 'aria-label': 'Field name', oninput: (e) => { f.name = e.target.value; markDirty(e); } }),
        h('select', { 'aria-label': 'Field type', onchange: (e) => { f.type = e.target.value; } }, ['text', 'number', 'boolean'].map((t) => h('option', { value: t, selected: (f.type || 'text') === t }, t))),
        h('label', { class: 'check small', title: 'Compared against the code by the kind\'s adapter' }, h('input', { type: 'checkbox', checked: f.bound, onchange: (e) => { f.bound = e.target.checked; } }), 'bound'),
        h('button', { class: 'ghost small', 'aria-label': `Remove ${f.name}`, onclick: () => { s.fields.splice(i, 1); drawFields(); } }, icon('x', 14)))),
      h('div', {}, h('button', { class: 'small', onclick: () => { (s.fields ||= []).push({ name: '', type: 'text' }); drawFields(); } }, 'Add a field')));
    fieldsBox.hidden = s.format !== 'fields';
  };
  drawFields();
  const writerHelp = { human: 'Only people, and it\'s signed. For verdicts, like playtest notes. Agents can read it but never write it.', agent: 'Only agents. For evidence, like simulation results.', any: 'People and agents both.' };
  const help = h('div', { class: 'faint small' }, writerHelp[s.writers]);
  const title = h('input', { value: s.title, oninput: (e) => { s.title = e.target.value; markDirty(e); } });
  const save = async () => {
    if (!s.title.trim()) return toast('A section needs a name', 'error');
    if (s.format === 'fields' && (s.fields || []).some((f) => !f.name.trim())) return toast('Every field needs a name', 'error');
    const out = await op('saveSection', { section: s }, { done: `${s.title} is saved` });
    if (!out) return null;
    const { ret } = ui;
    ui.editing = null;
    ui.draft = null;
    ui.ret = null;
    if (ret) {
      await op('addSection', { id: ret, section: out.id });
      location.hash = `#/node/${encodeURIComponent(ret)}`;
    } else state.rerender();
    return null;
  };
  const cancel = () => {
    const { ret } = ui;
    ui.editing = null;
    ui.draft = null;
    ui.ret = null;
    if (ret) location.hash = `#/node/${encodeURIComponent(ret)}`;
    else state.rerender();
  };
  const card = h('div', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, isNew ? 'New section' : s.title), h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: cancel }, icon('x', 15))),
    h('div', { class: 'card-body stack big' },
      h('label', { class: 'field' }, 'Name', title),
      h('label', { class: 'field' }, 'Format', h('select', { onchange: (e) => { s.format = e.target.value; drawFields(); } },
        [['text', 'Text'], ['log', 'Log: dated entries'], ['fields', 'Fields: named values'], ['table', 'Table']].map(([v, t]) => h('option', { value: v, selected: s.format === v }, t)))),
      fieldsBox,
      h('label', { class: 'field' }, 'Who can write it', h('select', { onchange: (e) => { s.writers = e.target.value; help.textContent = writerHelp[s.writers]; } },
        [['any', 'Anyone'], ['human', 'People only (signed)'], ['agent', 'Agents only']].map(([v, t]) => h('option', { value: v, selected: s.writers === v }, t))), help),
      h('div', { class: 'stack' }, h('div', { class: 'muted small' }, 'Available on'), chooser(kinds, s.applies_to === '*' ? kinds.map((k) => k.id) : s.applies_to || [], (v) => { s.applies_to = v; })),
      h('div', { class: 'stack' }, h('div', { class: 'muted small' }, 'Required on (added to every node of that kind)'), chooser(kinds, s.required_for || [], (v) => { s.required_for = v; })),
      h('label', { class: 'field' }, 'Description', h('input', { value: s.description || '', placeholder: 'Shown in the add-section menu', oninput: (e) => { s.description = e.target.value; } })),
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: save }, ui.ret ? `Save and add to ${ui.ret}` : 'Save'), h('button', { onclick: cancel }, 'Cancel'),
        !isNew ? h('button', { class: 'danger', onclick: async () => {
          await op('deleteSection', { id: s.id }, { done: `${s.title} was deleted. Its content stays on the nodes that had it` });
          ui.editing = null;
          state.rerender();
        } }, 'Delete') : null)));
  setTimeout(() => { if (isNew && !s.title) title.focus(); });
  return card;
}

function kindEditor() {
  const k = ui.draft;
  const isNew = !ui.editing.kind;
  const slots = Object.entries(k.slots || {}).map(([name, v]) => ({ name, ...v }));
  const box = h('div', { class: 'stack' });
  const draw = () => box.replaceChildren(h('div', { class: 'muted small' }, 'Asset slots. {id} stands for the node\'s id'), ...slots.map((slot, i) => h('div', { class: 'field-row', style: { gridTemplateColumns: '72px 1fr auto auto' } },
    h('input', { value: slot.name, placeholder: 'icon', 'aria-label': 'Slot name', oninput: (e) => { slot.name = e.target.value; } }),
    h('input', { value: slot.path || '', placeholder: 'assets/{id}.png', 'aria-label': 'Path rule', oninput: (e) => { slot.path = e.target.value; } }),
    h('label', { class: 'check small' }, h('input', { type: 'checkbox', checked: slot.optional, onchange: (e) => { slot.optional = e.target.checked; } }), 'optional'),
    h('button', { class: 'ghost small', 'aria-label': `Remove ${slot.name}`, onclick: () => { slots.splice(i, 1); draw(); } }, icon('x', 14)))),
  h('div', {}, h('button', { class: 'small', onclick: () => { slots.push({ name: '', path: '' }); draw(); } }, 'Add a slot')));
  draw();
  const close = () => { ui.editing = null; ui.draft = null; state.rerender(); };
  return h('div', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', {}, isNew ? 'New kind' : k.title), h('button', { class: 'icon-button', 'aria-label': 'Close', onclick: close }, icon('x', 15))),
    h('div', { class: 'card-body stack big' },
      h('label', { class: 'field' }, 'Name', h('input', { value: k.title || '', oninput: (e) => { k.title = e.target.value; } })),
      box,
      !isNew ? h('div', { class: 'stack' }, h('div', { class: 'muted small' }, 'Source of truth'),
        h('div', { class: 'row wrap' }, h('span', { class: `chip ${k.mode === 'design-led' ? 'solid-accent' : ''}` }, k.mode === 'design-led' ? 'Design-led' : 'Adopting'),
          h('button', { class: 'small', onclick: async () => {
            const mode = k.mode === 'design-led' ? 'adopting' : 'design-led';
            if (await op('setMode', { kind: k.id, mode }, { done: `${k.title} is now ${mode}` })) close();
          } }, k.mode === 'design-led' ? 'Go back to adopting' : 'Make design-led')),
        h('div', { class: 'faint small' }, k.mode === 'design-led' ? 'MakeAnything is the truth. A mismatch with the code blocks the commit.' : 'The code is the truth for now, and mismatches are only reported. Making it design-led is signed, and takes what\'s in the nodes as the starting point.')) : null,
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: async () => {
        const next = { ...k, slots: Object.fromEntries(slots.filter((x) => x.name.trim()).map(({ name, ...rest }) => [name.trim(), rest])) };
        if (await op('saveKind', { kind: next }, { done: `${k.title} is saved` })) close();
      } }, 'Save'), h('button', { onclick: close }, 'Cancel'))));
}

function people() {
  const d = state.data;
  const owner = d.session && d.humans.find((x) => x.id === d.session.human)?.role === 'owner';
  return h('section', { style: { marginTop: '22px' } }, h('h3', { style: { marginBottom: '7px' } }, 'People who can sign'),
    d.humans.length ? h('div', { class: 'card' }, d.humans.map((x) => h('div', { class: 'link-row', style: { padding: '7px 13px' } },
      h('span', {}, x.name || x.id, ' ', h('span', { class: 'chip' }, x.role), x.revoked_at ? [' ', h('span', { class: 'chip danger' }, 'revoked')] : null),
      owner && !x.revoked_at && x.id !== d.session.human ? h('button', { class: 'danger small', onclick: () => act(() => post('/api/human/revoke', { id: x.id }), { done: `${x.id}'s key was revoked` }) }, 'Revoke') : null)))
      : h('div', { class: 'empty' }, 'Nobody yet. Click "No key yet" at the bottom left.'),
    h('p', { class: 'muted small', style: { marginTop: '6px' } }, 'To add someone, they run ', h('code', {}, 'mk human create THEIR_ID'), ' and an owner runs ', h('code', {}, 'mk human add THEIR_ID --public-key FILE --as YOUR_ID'), '.'));
}

export default {
  render(route) {
    if (route.arg === 'new') {
      ui.editing = { new: true };
      ui.draft = blankSection(route.query.get('name') || '', route.query.get('kind'));
      ui.ret = route.query.get('node');
      history.replaceState(null, '', '#/schema');
    }
    const editor = ui.editing ? (ui.editing.section || ui.editing.new ? sectionEditor() : kindEditor()) : null;
    return h('div', { class: 'page' },
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Schema'), h('p', {}, 'What can be said about each kind of thing in this game. Click a cell to change it')),
        h('div', { class: 'row' },
          h('button', { onclick: () => { ui.editing = { new: true }; ui.draft = blankSection(); ui.ret = null; state.rerender(); } }, 'New section'),
          h('button', { onclick: () => { ui.editing = { newKind: true }; ui.draft = { title: '', slots: {} }; state.rerender(); } }, 'New kind'))),
      h('div', { class: editor ? 'schema-layout' : '' }, h('div', {}, grid(), people()), editor));
  },
  refresh(main) {
    return !!main.querySelector('.schema-layout');
  },
};

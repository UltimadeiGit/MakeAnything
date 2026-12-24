import { h, state, op, renderAsset, nodeLink, askUpload, dropTarget, classChip, showModal, closeModal } from '../lib.js';

const ui = { kind: null, filter: 'all', section: '', size: 136 };

function card(n) {
  const art = n.assets.find((a) => a.slot);
  const box = h('div', { class: `g-art ${art ? '' : 'none'}` }, art ? null : (n.missing.length ? `needs ${n.missing.join(', ')}` : 'no art'));
  if (art) renderAsset(art, box, { animate: false });
  if (n.missing[0]) {
    dropTarget(box, (file) => {
      const kind = state.data.kinds.find((k) => k.id === n.kind);
      askUpload(n.id, n.missing[0], file, { target: kind?.slots?.[n.missing[0]]?.path?.replace('{id}', n.id) });
    });
  }
  return h('a', { class: 'g-card', href: nodeLink(n.id) }, box,
    h('div', { class: 'g-title ellipsis', title: n.title }, n.title),
    h('div', { class: 'row wrap', style: { gap: '4px' } }, art ? classChip(art.class) : null, art?.origin === 'ai' ? h('span', { class: 'chip ai' }, 'AI') : null, art?.origin === 'unknown' ? h('span', { class: 'chip' }, 'origin?') : null, n.flagsOpen ? h('span', { class: 'chip danger' }, `${n.flagsOpen} desync`) : null, n.status === 'draft' ? h('span', { class: 'chip' }, 'draft') : null));
}

function newNode(kind) {
  const title = h('input', { required: true, placeholder: 'Name' });
  showModal(h('form', { class: 'stack big', onsubmit: async (e) => {
    e.preventDefault();
    const out = await op('createNode', { kind: kind.id, title: title.value.trim() });
    closeModal();
    if (out) location.hash = nodeLink(out.id);
  } }, h('h2', {}, `New ${kind.title}`), h('label', { class: 'field' }, 'Name', title), h('p', {}, 'It starts as a draft. Nothing has to match the code until you make it live.'),
  h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Create'), h('button', { type: 'button', onclick: closeModal }, 'Cancel'))));
}

export default {
  render() {
    const d = state.data;
    if (!d.kinds.length) return h('div', { class: 'page' }, h('h1', {}, 'Gallery'), h('div', { class: 'empty', style: { marginTop: '18px' } }, 'Add a kind in ', h('a', { href: '#/schema' }, 'Schema'), ' first.'));
    const withSlots = d.kinds.filter((k) => Object.keys(k.slots || {}).length);
    if (!ui.kind || !d.kinds.some((k) => k.id === ui.kind)) ui.kind = (withSlots[0] || d.kinds[0]).id;
    const kind = d.kinds.find((k) => k.id === ui.kind);
    let nodes = d.nodes.filter((n) => n.kind === ui.kind);
    const all = nodes.length;
    if (ui.filter === 'missing') nodes = nodes.filter((n) => n.missing.length);
    if (ui.filter === 'placeholder') nodes = nodes.filter((n) => n.assets.some((a) => a.class === 'placeholder'));
    if (ui.filter === 'ai') nodes = nodes.filter((n) => n.assets.some((a) => a.origin === 'ai'));
    if (ui.filter === 'unknown') nodes = nodes.filter((n) => n.assets.some((a) => a.origin === 'unknown'));
    if (ui.section) nodes = nodes.filter((n) => !n.sections.includes(ui.section));
    const sections = d.sections.filter((s) => s.applies_to === '*' || (s.applies_to || []).includes(ui.kind));
    const filters = [['all', 'All'], ['missing', 'Needs art'], ['placeholder', 'Placeholder'], ['ai', 'AI art'], ['unknown', 'Origin unknown']];
    const change = (fn) => (e) => { fn(e); state.rerender(); };
    return h('div', { class: 'page', style: { '--card': `${ui.size}px` } },
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Gallery'), h('p', {}, 'Everything of one kind side by side, to spot what doesn\'t belong')),
        h('button', { onclick: () => newNode(kind) }, `New ${kind.title}`)),
      h('div', { class: 'toolbar' },
        h('div', { class: 'tabs', role: 'tablist' }, d.kinds.map((k) => h('button', { class: ui.kind === k.id ? 'on' : '', role: 'tab', 'aria-selected': ui.kind === k.id ? 'true' : 'false', onclick: change(() => { ui.kind = k.id; ui.section = ''; }) }, `${k.title} ${d.nodes.filter((n) => n.kind === k.id).length}`))),
        h('select', { 'aria-label': 'Filter', onchange: change((e) => { ui.filter = e.target.value; }) }, filters.map(([v, t]) => h('option', { value: v, selected: ui.filter === v }, t))),
        sections.length ? h('select', { 'aria-label': 'Filter by missing section', onchange: change((e) => { ui.section = e.target.value; }) }, h('option', { value: '' }, 'Any sections'), sections.map((s) => h('option', { value: s.id, selected: ui.section === s.id }, `Without ${s.title}`))) : null,
        h('label', { class: 'row small muted', style: { marginLeft: 'auto' } }, 'Size', h('input', { type: 'range', min: 90, max: 260, value: ui.size, oninput: (e) => { ui.size = Number(e.target.value); e.target.closest('.page').style.setProperty('--card', `${ui.size}px`); } })),
        h('span', { class: 'muted small' }, `${nodes.length} of ${all}`)),
      nodes.length ? h('div', { class: 'gallery' }, nodes.map(card)) : h('div', { class: 'empty' }, 'Nothing matches.'));
  },
};


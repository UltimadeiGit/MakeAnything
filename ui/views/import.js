import { h, get, post, act, state, upload, toast } from '../lib.js';

const thumb = (path) => (/\.(png|jpe?g|gif|webp)$/i.test(path) ? h('img', { src: `/asset?path=${encodeURIComponent(path)}`, alt: '', loading: 'lazy' }) : h('span', { class: 'faint small' }, path.split('.').pop()));

const slotsOf = (n) => Object.keys(state.data.kinds.find((k) => k.id === n.kind)?.slots || {});

function row(path) {
  const nodes = state.data.nodes.filter((n) => slotsOf(n).length);
  const stem = path.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();
  const guess = nodes.find((n) => n.id === stem);
  const pick = h('select', { 'aria-label': `Node for ${path}` }, h('option', { value: '' }, 'Assign to…'), nodes.map((n) => h('option', { value: n.id, selected: guess === n }, n.title)));
  return h('div', { class: 'asset-row' }, h('div', { class: 'asset-thumb' }, thumb(path)),
    h('div', { class: 'mono small ellipsis', title: path }, path),
    h('div', { class: 'row' }, pick, h('button', { class: 'small', onclick: async () => {
      const node = state.data.nodes.find((n) => n.id === pick.value);
      if (!node) return toast('Choose a node first', 'error');
      const slot = slotsOf(node)[0];
      await act(() => post('/api/asset/assign', { node: node.id, slot, path }), { done: `${path} is ${node.title}'s ${slot}` });
      state.rerender();
      return null;
    } }, 'Assign')));
}

async function addFiles(files) {
  let matched = 0;
  let library = 0;
  for (const file of files) {
    const stem = file.name.replace(/\.[^.]+$/, '').toLowerCase();
    const node = state.data.nodes.find((n) => n.id === stem && slotsOf(n).length);
    const url = node
      ? `/api/upload?node=${encodeURIComponent(node.id)}&slot=${slotsOf(node)[0]}&class=real&origin=unknown&name=${encodeURIComponent(file.name)}`
      : `/api/upload?class=design-only&origin=unknown&name=${encodeURIComponent(file.name)}`;
    await upload(url, file).then(() => { if (node) matched++; else library++; }).catch((e) => toast(`${file.name}: ${e.message}`, 'error'));
  }
  toast(`${matched} file(s) matched a node by name. ${library} went to the design library's inbox`);
  await state.reload();
}

export default {
  alwaysFresh: true,
  async render() {
    const { files } = await get('/api/unassigned');
    const input = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => addFiles([...input.files]) });
    const folder = h('input', { type: 'file', multiple: true, webkitdirectory: true, hidden: true, onchange: () => addFiles([...folder.files]) });
    const zone = h('div', { class: 'drop-zone' }, 'Drop files here, or ', h('button', { class: 'small', onclick: () => input.click() }, 'Choose files'), ' ', h('button', { class: 'small', onclick: () => folder.click() }, 'Choose a folder'), input, folder,
      h('div', { class: 'small faint', style: { marginTop: '6px' } }, 'A file named after a node fills its first slot as a real asset. Anything else goes to the design library\'s inbox. Origins start as unknown until you set them.'));
    zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('drop-on'); });
    zone.addEventListener('dragleave', () => zone.classList.remove('drop-on'));
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      zone.classList.remove('drop-on');
      addFiles([...e.dataTransfer.files]);
    });
    return h('div', { class: 'page narrow' },
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Import'), h('p', {}, 'Bring assets in, and give unclaimed files a home'))),
      zone,
      h('section', {}, h('h3', { style: { marginBottom: '7px' } }, `Files in the game that no node claims (${files.length})`),
        files.length ? h('div', { class: 'card asset-list' }, files.slice(0, 300).map(row)) : h('div', { class: 'empty' }, 'Every asset file belongs to a node.'),
        files.length > 300 ? h('p', { class: 'muted small', style: { marginTop: '6px' } }, `Showing the first 300. Use `, h('code', {}, 'assets.ignore'), ' in project.yaml to leave out what isn\'t art.') : null));
  },
};


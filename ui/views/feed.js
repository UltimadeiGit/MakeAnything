import { h, get, post, state, diffView, toast } from '../lib.js';

function fileLink(path, hash, holder) {
  return h('button', { class: 'file-link', onclick: async () => {
    const { diff } = await get(`/api/diff?path=${encodeURIComponent(path)}${hash ? `&hash=${hash}` : ''}`);
    holder.replaceChildren(h('div', { class: 'row spread', style: { margin: '8px 0 4px' } }, h('span', { class: 'mono small' }, path), h('button', { class: 'ghost small', onclick: () => holder.replaceChildren() }, 'Hide')), diffView(diff));
  } }, path);
}

export default {
  alwaysFresh: true,
  async render() {
    const feed = await get('/api/feed');
    if (!feed.git) {
      return h('div', { class: 'page narrow' }, h('h1', {}, 'Review feed'), h('div', { class: 'empty', style: { marginTop: '18px' } }, 'This project isn\'t a git repository, so there\'s no history to review.'));
    }
    return h('div', { class: 'page narrow' },
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Review feed'), h('p', {}, 'What changed in the design and the assets since you last looked')),
        feed.head && feed.commits.length ? h('button', { onclick: async () => {
          await post('/api/feed/seen', { head: feed.head });
          toast('Marked as reviewed');
          state.rerender();
        } }, 'Mark all as reviewed') : null),
      feed.working.length ? h('section', { class: 'mail-group' }, h('h3', { style: { marginBottom: '7px' } }, 'Not committed yet'),
        h('div', { class: 'card' }, h('div', { class: 'commit stack' }, feed.working.map((f) => {
          const holder = h('div');
          return h('div', {}, h('span', { class: 'chip', style: { marginRight: '8px' } }, f.status), fileLink(f.path, null, holder), holder);
        })))) : null,
      feed.commits.length ? h('section', {}, h('h3', { style: { marginBottom: '7px' } }, 'Commits'),
        h('div', { class: 'card' }, feed.commits.map((c) => h('div', { class: 'commit' },
          h('div', { class: 'row spread' }, h('b', { class: 'grow ellipsis' }, c.subject), c.agent ? h('span', { class: 'chip pending' }, 'agent') : h('span', { class: 'chip' }, 'person')),
          h('div', { class: 'faint small' }, `${c.author} · ${new Date(c.at).toLocaleString()} · ${c.hash.slice(0, 8)}`),
          h('div', { class: 'stack', style: { gap: '2px', marginTop: '5px' } }, c.files.map((f) => {
            const holder = h('div');
            return h('div', {}, fileLink(f.path, c.hash, holder), holder);
          })))))) : !feed.working.length ? h('div', { class: 'empty' }, 'Nothing has changed since you last looked.') : null);
  },
};

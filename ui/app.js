import { h, get, post, state, setToken, hasToken, askUnlock, toast, closeModal, prefs, icon } from './lib.js';
import { closeDrawer } from './drawer.js';
import { graph } from './graph.js';
import { agent } from './agent.js';
import mailbox from './views/mailbox.js';
import feed from './views/feed.js';
import gallery from './views/gallery.js';
import node from './views/node.js';
import schema from './views/schema.js';
import importer from './views/import.js';
import issues from './views/issues.js';
import timeline from './views/timeline.js';

const VIEWS = { mailbox, feed, gallery, node, schema, import: importer, check: issues, timeline, graph: { render: () => h('div') } };
const NAV = [
  ['mailbox', 'Mailbox', 'inbox', (d) => d.mailbox.length],
  ['feed', 'Review feed', 'git-commit-horizontal'],
  ['graph', 'Graph', 'share-2'],
  ['timeline', 'Timeline', 'calendar-range', (d) => d.timeline?.progress?.all.doing, 'quiet'],
  ['gallery', 'Gallery', 'layout-grid'],
  ['schema', 'Schema', 'table-2'],
  ['import', 'Import', 'upload'],
  ['check', 'Check', 'circle-check', (d) => d.issues.filter((i) => i.severity === 'error').length, 'danger'],
];
const SCREENS = { mailbox: 'the Mailbox', feed: 'the review feed', graph: 'the concept graph', timeline: 'the timeline', gallery: 'the gallery', node: 'a node', schema: 'the schema window', import: 'the import screen', check: 'the check results' };
const NARROW = 1000;

function route() {
  const [path, query = ''] = (location.hash.replace(/^#\/?/, '') || 'mailbox').split('?');
  const [view, ...rest] = path.split('/');
  return { view: VIEWS[view] ? view : 'mailbox', arg: rest.map(decodeURIComponent).join('/'), query: new URLSearchParams(query) };
}

const graphShown = (r) => r.view === 'graph' || (r.view === 'node' && prefs.graphOpen && innerWidth >= NARROW);

// The graph stays put while nodes open beside it, so it's laid out here and not redrawn by a view.
function arrange() {
  const r = route();
  const show = graphShown(r);
  const split = show && r.view === 'node';
  const app = document.getElementById('app');
  app.classList.toggle('graph-only', show && !split);
  app.classList.toggle('split', split);
  app.classList.toggle('rail-small', prefs.navSmall);
  document.getElementById('graph-pane').hidden = !show;
  document.getElementById('divider').hidden = !split;
  document.getElementById('view').hidden = show && !split;
  document.documentElement.style.setProperty('--graph-width', `${prefs.graphWidth}px`);
  if (show) {
    graph.sync();
    graph.select(r.view === 'node' ? r.arg : null);
    // The pane has just changed shape, so bring the whole picture back into it.
    if (split !== wasSplit) requestAnimationFrame(() => (split ? graph.frameSelection() : wasSplit !== null && graph.fit()));
    wasSplit = split;
  } else wasSplit = null;
}

let wasSplit = null;

function renderNav() {
  const d = state.data;
  const r = route();
  const now = r.view === 'node' && graphShown(r) ? 'graph' : r.view;
  const me = d.session && d.humans.find((x) => x.id === d.session.human);
  document.getElementById('nav').replaceChildren(
    h('div', { class: 'brand' }, h('div', { class: 'brand-mark', 'aria-hidden': 'true' }, 'M'), h('div', { class: 'brand-text' }, h('b', { class: 'ellipsis' }, d.project.name), h('span', {}, 'MakeAnything'))),
    ...NAV.map(([id, label, glyph, count, tone]) => {
      const n = count ? count(d) : 0;
      return h('a', { class: `nav-link ${now === id ? 'active' : ''}`, href: `#/${id}`, title: label, 'aria-current': now === id ? 'page' : null },
        icon(glyph, 17), h('span', { class: 'nav-label' }, label), n ? h('span', { class: `count ${tone || ''}` }, n) : null);
    }),
    h('div', { class: 'nav-foot' },
      h('button', { class: 'identity', title: me ? 'Click to lock your key' : 'Click to unlock your key', onclick: async () => {
        if (hasToken()) {
          await post('/api/lock');
          setToken(null);
          toast('Your key is locked');
          await state.reload();
        } else askUnlock();
      } }, icon(me ? 'lock-open' : 'key-round', 16), h('span', { class: 'identity-text' }, me ? [h('b', { class: 'ellipsis' }, me.name || me.id), h('span', {}, 'Signing unlocked')]
        : [h('b', {}, d.humans.length ? 'Key locked' : 'No key yet'), h('span', {}, d.humans.length ? 'Unlock to sign' : d.localIdentities.length ? 'Use yours' : 'Create yours')])),
      h('button', { class: 'icon-button nav-fold', title: 'Collapse the sidebar', 'aria-label': 'Collapse the sidebar', onclick: () => { prefs.set('navSmall', !prefs.navSmall); arrange(); } }, icon('panel-left', 16))),
  );
}

let shown = null;
let latest = 0;
let signature = '';

async function renderMain({ force } = {}) {
  const holder = document.getElementById('view');
  const r = route();
  const key = `${r.view}/${r.arg}`;
  const changedRoute = key !== shown;
  // Never pull the page out from under someone who is typing.
  if (!force && !changedRoute && holder.querySelector('[data-dirty]')) return;
  const view = VIEWS[r.view];
  if (!force && !changedRoute && view.refresh && await view.refresh(holder, r)) return;
  const mine = ++latest;
  const typingBefore = !!holder.querySelector('[data-dirty]');
  const out = await view.render(r);
  // Views load their data, so a render that began earlier can finish later. Only the newest counts.
  if (mine !== latest) return;
  // Someone may have started typing while that was loading. Their text comes first.
  if (!changedRoute && holder.querySelector('[data-dirty]') && (!force || !typingBefore)) return;
  const scroll = changedRoute ? 0 : holder.scrollTop;
  if (changedRoute) out.classList.add('enter');
  holder.replaceChildren(out);
  holder.scrollTop = scroll;
  shown = key;
}

state.reload = async () => {
  try {
    state.data = await get('/api/state');
    const next = JSON.stringify(state.data);
    const same = next === signature;
    signature = next;
    renderNav();
    arrange();
    const view = VIEWS[route().view];
    // A picture that hasn't changed shouldn't flicker. Some views have data of their own to compare.
    if (!same || view.refresh || view.alwaysFresh) await renderMain();
  } catch (e) {
    toast(e.message, 'error');
  }
};
state.rerender = () => renderMain({ force: true });
state.rearrange = () => {
  renderNav();
  arrange();
  return renderMain({ force: true });
};

function routeInfo() {
  const r = route();
  const n = r.view === 'node' ? state.data?.nodes.find((x) => x.id === r.arg) : null;
  return { screen: SCREENS[r.view], node: n?.id, label: n?.title || SCREENS[r.view]?.replace(/^(the|a) /, '').replace(/^./, (c) => c.toUpperCase()), graphOpen: graphShown(r) };
}

window.addEventListener('hashchange', async () => {
  closeDrawer();
  renderNav();
  arrange();
  await renderMain({ force: true });
  agent.routeChanged(routeInfo().label);
});
window.addEventListener('resize', arrange);
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!document.getElementById('modal').hidden) closeModal();
  else closeDrawer();
});

// Dragging the line between the graph and the node.
const divider = document.getElementById('divider');
const setWidth = (w) => {
  prefs.graphWidth = Math.max(280, Math.min(w, document.getElementById('main').clientWidth - 420));
  document.documentElement.style.setProperty('--graph-width', `${prefs.graphWidth}px`);
};
divider.addEventListener('pointerdown', (e) => {
  divider.setPointerCapture(e.pointerId);
  const left = document.getElementById('main').getBoundingClientRect().left;
  document.body.classList.add('resizing');
  const move = (ev) => setWidth(ev.clientX - left);
  const up = () => {
    divider.removeEventListener('pointermove', move);
    divider.removeEventListener('pointerup', up);
    document.body.classList.remove('resizing');
    prefs.set('graphWidth', prefs.graphWidth);
  };
  divider.addEventListener('pointermove', move);
  divider.addEventListener('pointerup', up);
});
divider.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  setWidth(prefs.graphWidth + (e.key === 'ArrowLeft' ? -40 : 40));
  prefs.set('graphWidth', prefs.graphWidth);
});

state.data = await get('/api/state');
signature = JSON.stringify(state.data);
graph.mount(document.getElementById('graph-pane'), { onHide: () => { prefs.set('graphOpen', false); state.rearrange(); } });
agent.mount(routeInfo);
renderNav();
arrange();
await renderMain({ force: true });
agent.routeChanged(routeInfo().label);

let timer = null;
const events = new EventSource('/events');
events.onmessage = (e) => {
  if (e.data !== 'change') return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    state.reload();
    agent.filesChanged();
  }, 120);
};
events.addEventListener('agent', (e) => agent.event(JSON.parse(e.data)));

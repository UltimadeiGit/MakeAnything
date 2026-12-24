import { h, state } from '../lib.js';

const target = (i) => {
  const node = state.data.nodes.find((n) => i.target === `design/nodes/${n.kind}/${n.id}.md`);
  return node ? h('a', { href: `#/node/${encodeURIComponent(node.id)}` }, node.title) : h('span', { class: 'path' }, i.target);
};

export default {
  render() {
    const { issues } = state.data;
    const errors = issues.filter((i) => i.severity === 'error');
    const warnings = issues.filter((i) => i.severity !== 'error');
    const list = (items, label, chip) => (items.length ? h('section', { class: 'mail-group' }, h('h3', { style: { marginBottom: '7px' } }, `${label} (${items.length})`),
      h('div', { class: 'card' }, items.map((i) => h('div', { class: 'issue' }, h('span', { class: `chip ${chip}` }, i.code === 'desync' ? 'desync' : chip === 'danger' ? 'error' : 'warn'), h('div', {}, h('div', {}, i.message), h('div', { class: 'small' }, target(i))))))) : null);
    return h('div', { class: 'page narrow' },
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Check'), h('p', {}, 'What ', h('code', {}, 'mk check'), ' finds, which CI also runs'))),
      !issues.length ? h('div', { class: 'empty' }, 'Everything checks out.') : null,
      list(errors, 'Errors', 'danger'), list(warnings, 'Warnings', ''));
  },
};

import { h, state, nodeLink, pickFile, askUpload, icon } from '../lib.js';
import { openFlag, openProposal, openTask, openCode } from '../drawer.js';

const GROUPS = [
  ['flag', 'Desync warnings'],
  ['code', 'Code to trust'],
  ['proposal', 'Proposals from agents'],
  ['placeholder', 'Questions about assets'],
  ['task', 'Tasks for you'],
  ['art', 'Art needed'],
];

const ICONS = { code: 'terminal', flag: 'triangle-alert', proposal: 'git-pull-request', placeholder: 'image', task: 'message-square', art: 'image', 'feel-check': 'lightbulb', 'bound-edit': 'file-pen', 'bind-suggestion': 'link', code: 'hammer' };

function open(item) {
  if (item.kind === 'flag') return openFlag(item.id);
  if (item.kind === 'proposal') return openProposal(item.id);
  if (item.kind === 'task') return openTask(item.id);
  if (item.kind === 'code') return openCode(item.id);
  location.hash = nodeLink(item.node);
  return null;
}

function line(item) {
  const action = item.kind === 'art'
    ? h('span', { class: 'button small', role: 'button', tabindex: 0, onclick: (e) => {
      e.stopPropagation();
      pickFile((file) => askUpload(item.node, item.slot, file, { target: item.subtitle.replace('Goes to ', '') }));
    } }, 'Upload') : null;
  const tag = item.type && item.kind === 'task' ? h('span', { class: 'chip' }, item.type) : null;
  return h('button', { class: `mail ${item.kind}`, onclick: () => open(item) },
    h('span', { class: 'mail-icon' }, icon(ICONS[item.type] || ICONS[item.kind], 16)),
    h('span', { class: 'grow' }, h('div', { class: 'title' }, item.title), item.subtitle ? h('div', { class: 'sub ellipsis' }, item.subtitle) : null),
    tag, action);
}

export default {
  render() {
    const d = state.data;
    const errors = d.issues.filter((i) => i.severity === 'error').length;
    const items = d.mailbox;
    return h('div', { class: 'page narrow' },
      h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Mailbox'),
        h('p', {}, items.length ? `${items.length} thing${items.length === 1 ? '' : 's'} only a person can settle` : 'Nothing needs you right now')),
      errors ? h('a', { class: 'button', href: '#/check' }, `${errors} problem${errors === 1 ? '' : 's'} in the check`) : null),
      !d.nodes.length ? h('div', { class: 'empty' }, 'This project has no nodes yet. Define a kind in ', h('a', { href: '#/schema' }, 'Schema'), ', or run ', h('code', {}, 'mk adopt KIND'), '.') : null,
      GROUPS.map(([kind, title]) => {
        const group = items.filter((i) => i.kind === kind);
        if (!group.length) return null;
        return h('section', { class: 'mail-group' }, h('h3', {}, title, h('span', { class: 'count quiet' }, group.length)), h('div', { class: 'mail-list' }, group.map(line)));
      }));
  },
};


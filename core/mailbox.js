// What only a person can do, worked out fresh from the files. It's never stored.
import { slotProblems, gamePath } from './assets.js';
import { proposalHash } from './project.js';
import { untrustedCode } from './trust.js';

export function mailbox(p, { human } = {}) {
  const items = [];
  const mine = (assignee) => !human || !assignee || assignee === 'humans' || assignee === human;

  for (const flag of p.flags.values()) {
    if (flag.meta.status === 'approved') continue;
    const hit = p.binding(flag.meta.binding);
    items.push({
      kind: 'flag', id: flag.id, title: hit ? `"${hit.text}"` : flag.meta.binding,
      subtitle: flag.meta.status === 'fix-requested' ? 'Fix requested. Still needs your approval' : 'Code may have broken this passage',
      node: flag.meta.binding.split('#')[0], status: flag.meta.status, files: flag.meta.files || [], at: flag.meta.created_at,
    });
  }
  for (const item of untrustedCode(p)) {
    items.push({ kind: 'code', id: item.object, title: `Trust ${item.label}?`, subtitle: `${item.why} It won't run until you've read and signed it.` });
  }
  for (const proposal of p.proposals.values()) {
    if (proposal.meta.status !== 'pending') continue;
    items.push({
      kind: 'proposal', id: proposal.id, title: proposal.meta.title || `New section: ${proposal.section?.title}`,
      subtitle: `An agent proposes a section on ${Object.keys(proposal.nodes).length} node(s)`,
      hash: proposalHash(proposal), at: proposal.meta.created_at,
    });
  }
  for (const task of p.tasks.values()) {
    if (task.meta.status !== 'open' || task.meta.assignee === 'agent' || !mine(task.meta.assignee)) continue;
    items.push({
      kind: 'task', id: task.id, type: task.meta.type, title: task.meta.title || task.id,
      subtitle: task.body.split('\n')[0], node: task.meta.about?.[0], assignee: task.meta.assignee, at: task.meta.created_at,
    });
  }
  for (const node of p.nodes.values()) {
    if (node.meta.status === 'deprecated') continue;
    for (const problem of slotProblems(p, node)) {
      if (problem.code === 'slot-missing') {
        items.push({ kind: 'art', id: `${node.id}/${problem.slot}`, title: `${node.meta.title || node.id} needs ${problem.slot} art`, subtitle: `Goes to ${gamePath(p, node, problem.slot)}`, node: node.id, slot: problem.slot });
      } else if (problem.code === 'placeholder-replaced') {
        items.push({ kind: 'placeholder', id: `${node.id}/${problem.slot}`, title: `Is this now the real ${problem.slot} for ${node.meta.title || node.id}?`, subtitle: problem.message, node: node.id, slot: problem.slot });
      }
    }
  }
  const order = { flag: 0, code: 1, proposal: 2, placeholder: 3, task: 4, art: 5 };
  return items.sort((a, b) => order[a.kind] - order[b.kind]);
}

#!/usr/bin/env node
// Stands in for an agent in tests of mk generate. GEN_SCRIPT says how it behaves, a word per behaviour.
import fs from 'node:fs';
const prompt = fs.readFileSync(0, 'utf8');
const does = new Set((process.env.GEN_SCRIPT || '').split(',').filter(Boolean));
const retrying = prompt.includes('## What was wrong last time');
const log = process.env.GEN_LOG;
const task = prompt.match(/^# Task: (.*)$/m)[1];
if (log) fs.appendFileSync(log, `${task}${retrying ? ' (retry)' : ''}\n`);
if (does.has('cant-run')) {
  console.error('Not logged in');
  process.exit(1);
}
const w = (rel, text) => {
  fs.mkdirSync(rel.split('/').slice(0, -1).join('/'), { recursive: true });
  fs.writeFileSync(rel, text);
};
const PLAN = {
  summary: 'A small game of swords and rules.',
  kinds: [
    { id: 'item', title: 'Item', why: 'The things you hold.', source: 'adapter', adapter: 'items', sources: ['data/items.json'], expected: 2, slots: { icon: { path: 'assets/{id}.png' } } },
    { id: 'rule', title: 'Rule', why: 'How the game works.', source: 'files', sources: ['docs/design.md'], expected: 1 },
  ],
  sections: [
    { id: 'does', title: 'What it does', format: 'text', writers: 'any', applies_to: ['item', 'rule'], required_for: ['item', 'rule'] },
    { id: 'stats', title: 'Numbers', format: 'fields', writers: 'any', applies_to: ['item'], required_for: ['item'], fields: [{ name: 'power', type: 'number', suggest_bound: true }] },
  ],
  link_types: { 'part-of': { title: 'part of' }, uses: { title: 'uses' } },
  human_sections: [{ title: 'Playtest Notes', applies_to: ['item'], why: 'What it felt like.' }],
  questions: ['Is docs/design.md still current?'],
};
if (does.has('two-adapters')) {
  PLAN.kinds.push({ id: 'foe', title: 'Foe', why: 'What you fight.', source: 'adapter', adapter: 'foes', sources: ['data/items.json'], expected: 1 });
  for (const s of PLAN.sections) for (const list of [s.applies_to, s.required_for]) list.push('foe');
}
const yaml = (v) => JSON.stringify(v, null, 1); // JSON is YAML
if (task.startsWith('plan')) {
  if (does.has('stray') && !retrying) w('src/game.js', '// an agent was here\n');
  if (does.has('bad-plan') && !retrying) {
    w('.mk-gen/plan.yaml', yaml({ ...PLAN, kinds: [{ ...PLAN.kinds[0], mode: 'design-led', sources: ['no/such/file'] }], sections: [{ ...PLAN.sections[0], writers: 'human' }] }));
  } else if (prompt.includes('add a boss kind')) {
    w('.mk-gen/plan.yaml', yaml({ ...PLAN, summary: 'Replanned with a boss.', }));
  } else w('.mk-gen/plan.yaml', yaml(PLAN));
} else if (task.startsWith('write the adapter for the kind "foe"')) {
  w('design/adapters/foes.mjs', "export default {\n  list: () => [{ id: 'slime', title: 'Slime', code: ['data/items.json'], sections: { does: 'Oozes.' } }],\n  read: () => ({ slime: { power: { value: 3, from: 'data/items.json' } } }),\n};\n");
} else if (task.startsWith('write the adapter')) {
  if (does.has('bad-syntax') && !retrying) w('design/adapters/items.mjs', 'export default { oops');
  else if (does.has('sneaky-adapter') && !retrying) w('design/adapters/items.mjs', "import fs from 'node:fs';\nexport default { list: () => [], read: () => ({}) };\n");
  else if (does.has('throws') && !prompt.includes('threw an error')) w('design/adapters/items.mjs', "export default { list() { throw new Error('boom'); }, read: () => ({}) };\n");
  else w('design/adapters/items.mjs', "export default {\n  list: ({ store }) => JSON.parse(store.read('data/items.json')).map((i) => ({ id: i.id, title: i.title, code: ['data/items.json'], sections: { does: i.does } })),\n  read: ({ store }) => Object.fromEntries(JSON.parse(store.read('data/items.json')).map((i) => [i.id, { power: { value: i.power, from: 'data/items.json' } }])),\n};\n");
} else if (task.startsWith('write the nodes')) {
  const good = '---\nid: combat\nkind: rule\ntitle: Combat\nstatus: draft\ncode: [src/game.js]\n---\n## What it does {#does}\nThe doc says swords hit things.\n';
  if (does.has('always-bad')) w('design/nodes/rule/combat.md', good.replace('status: draft', 'status: live'));
  else if (does.has('live') && !retrying) w('design/nodes/rule/combat.md', good.replace('status: draft', 'status: live'));
  else if (does.has('bound') && !retrying) w('design/nodes/rule/combat.md', good.replace('The doc', '<bound id="b-1">The doc</bound>'));
  else if (does.has('locked') && !retrying) w('design/nodes/rule/combat.md', good.replace('status: draft', 'status: draft\nlocked: ["*"]'));
  else if (does.has('edit-src') && !retrying) {
    w('design/nodes/rule/combat.md', good);
    w('src/game.js', '// changed by the agent\n');
  } else if (does.has('touch-existing') && !retrying) {
    w('design/nodes/rule/combat.md', good);
    w('design/nodes/rule/old.md', fs.readFileSync('design/nodes/rule/old.md', 'utf8').replace('A person wrote this.', 'An agent rewrote this.'));
  } else w('design/nodes/rule/combat.md', good);
} else if (task.startsWith('link the nodes')) {
  const file = 'design/nodes/rule/combat.md';
  const add = (text, links) => text.replace('status: draft', `status: draft\nlinks: ${links}`);
  // As a real agent would on a retry, it corrects what it wrote.
  const clean = (t) => t.replace(/\nlinks: .*/, '').replace('swords tickle', 'swords hit');
  const text = clean(fs.readFileSync(file, 'utf8'));
  const sword = 'design/nodes/item/sword.md';
  if (retrying) w(sword, clean(fs.readFileSync(sword, 'utf8')));
  if (does.has('bad-link') && !retrying) w(file, add(text, '[{ to: nowhere, type: uses }]'));
  else if (does.has('link-rewrite') && !retrying) w(file, add(text, '[{ to: sword, type: uses }]').replace('swords hit', 'swords tickle'));
  else if (does.has('loop') && !retrying) {
    w(file, add(text, '[{ to: sword, type: part-of }]'));
    const s = 'design/nodes/item/sword.md';
    w(s, add(fs.readFileSync(s, 'utf8'), '[{ to: combat, type: part-of }]'));
  } else w(file, add(text, '[{ to: sword, type: uses }]'));
}
console.log(`Did: ${task}`);

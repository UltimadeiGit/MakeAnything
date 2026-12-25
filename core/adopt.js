// Bringing a kind's things in from its adapter, for `mk adopt` and `mk generate`.
import { slug, syncHash, writeFields, writeNode } from './format.js';
import { boundValues, loadAdapters, modeOf } from './check.js';

export async function importFromAdapter(p, kindId, { status = 'live' } = {}) {
  const kind = p.kinds[kindId];
  if (!kind?.adapter) throw new Error(`${kindId} needs an adapter to import from`);
  if (modeOf(kind) === 'design-led') throw new Error(`${kindId} is design-led, so the code no longer flows into it`);
  const adapter = (await loadAdapters(p))[kind.adapter];
  if (!adapter) throw new Error(`the adapter ${kind.adapter} isn't there, or hasn't been signed. Run \`mk trust --as YOUR_ID\``);
  if (!adapter.list) throw new Error(`the adapter ${kind.adapter} has no list()`);
  // Only this kind's, as the others' adapters may not be written yet, or may be broken.
  const values = await boundValues(p, { only: kindId });
  const made = [];
  for (const item of adapter.list({ store: p.store, config: p.config, kind: kindId })) {
    if (item.id !== slug(item.id)) throw new Error(`the id "${item.id}" should be lower-case, with hyphens`);
    if (p.node(item.id)) continue;
    const sections = [];
    for (const s of Object.values(p.sections)) {
      const wanted = (s.required_for || []).includes(kindId) || item.sections?.[s.id] !== undefined;
      if (!wanted) continue;
      if (s.format === 'fields') {
        const held = Object.fromEntries((s.fields || []).map((f) => [f.name, values[item.id]?.[f.name]?.value ?? item.fields?.[f.name] ?? null]));
        sections.push({ id: s.id, title: s.title, body: writeFields(held) });
      } else sections.push({ id: s.id, title: s.title, body: item.sections?.[s.id] || '' });
    }
    const node = {
      meta: { id: item.id, kind: kindId, title: item.title || item.id, status, ...(item.links ? { links: item.links } : {}), ...(item.slots ? { slots: item.slots } : {}), ...(item.code ? { code: item.code } : {}) },
      preamble: '', sections, id: item.id, file: p.p(`nodes/${kindId}/${item.id}.md`),
    };
    if (status === 'live') node.meta.synced = syncHash(node, p.sections);
    p.store.write(node.file, writeNode(node));
    made.push(item.id);
  }
  return { made };
}

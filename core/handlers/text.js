// The fallback for anything readable as text.
export default {
  id: 'text',
  match: () => true,
  render(asset, element, context) {
    const pre = document.createElement('pre');
    pre.className = 'asset-text';
    pre.textContent = 'Loading…';
    fetch(context.url(asset.path)).then((r) => r.text()).then((t) => { pre.textContent = t.slice(0, 20000); });
    element.append(pre);
  },
  describe(asset, context) {
    return { text: `File, ${context.size(asset.path)} bytes` };
  },
  validate() { return []; },
};

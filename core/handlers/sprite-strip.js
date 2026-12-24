// A row of frames in one PNG, with the frame width and timings kept in a manifest that the game
// also reads (handlers.sprite-strip.manifest in project.yaml). A picture and its entry are one asset.
const nameOf = (path) => path.split('/').pop().replace(/\.png$/i, '');

export default {
  id: 'sprite-strip',
  match(asset, context) {
    return /\.png$/i.test(asset.path) && !!context.manifest?.() && nameOf(asset.path) in context.manifest();
  },
  render(asset, element, context) {
    const { width = 32, times = [100] } = asset.meta || {};
    const canvas = document.createElement('canvas');
    canvas.className = 'art';
    const img = new Image();
    img.onload = () => {
      const frames = Math.max(1, Math.floor(img.naturalWidth / width));
      canvas.width = width;
      canvas.height = img.naturalHeight;
      const g = canvas.getContext('2d');
      g.imageSmoothingEnabled = false;
      let frame = 0;
      const draw = () => {
        g.clearRect(0, 0, canvas.width, canvas.height);
        g.drawImage(img, frame * width, 0, width, img.naturalHeight, 0, 0, width, img.naturalHeight);
      };
      draw();
      if (frames > 1 && context.animate !== false) {
        const step = () => {
          if (!canvas.isConnected) return;
          frame = (frame + 1) % frames;
          draw();
          setTimeout(step, times[frame % times.length] || 100);
        };
        setTimeout(step, times[0] || 100);
      }
    };
    img.src = context.url(asset.path);
    element.append(canvas);
  },
  meta(asset, context) {
    const entry = context.manifest()[nameOf(asset.path)] || {};
    const info = context.imageInfo(asset.path);
    const frames = info && entry.width ? Math.max(1, Math.floor(info.width / entry.width)) : 1;
    return { ...entry, frames, sheet: info };
  },
  describe(asset, context) {
    const m = this.meta(asset, context);
    const ranges = Object.entries(m).filter(([, v]) => Array.isArray(v) && v.length === 2 && !['times'].includes(v)).map(([k, v]) => `${k} ${v[0]}-${v[1]}`);
    return { text: `Sprite strip: ${m.frames} frame(s), each ${m.width}x${m.sheet?.height ?? '?'}${ranges.length ? `; ${ranges.join(', ')}` : ''}`, preview: asset.path, ...m };
  },
  validate(asset, slot, context) {
    const problems = [];
    const entry = context.manifest()[nameOf(asset.path)];
    const info = context.imageInfo(asset.path);
    if (!entry) problems.push(`${asset.path} has no entry in the manifest, so the game won't load it`);
    else if (info && entry.width && info.width % entry.width) problems.push(`${asset.path} is ${info.width} wide, which isn't a whole number of ${entry.width}-wide frames`);
    return problems;
  },
  // A new picture may have a different layout, so its entry is updated in the same operation.
  upload(asset, meta, context) {
    const values = {};
    if (meta.width) values.width = Number(meta.width);
    if (meta.times) values.times = meta.times;
    const known = nameOf(asset.path) in context.manifest();
    if (!known && !values.width) values.width = context.imageInfo(asset.path)?.height;
    if (!known && !values.times) values.times = [100];
    if (Object.keys(values).length) context.setManifest(nameOf(asset.path), values);
  },
};

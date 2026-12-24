// Any picture the browser can show.
export default {
  id: 'image',
  match: (asset) => /\.(png|jpe?g|gif|webp|svg)$/i.test(asset.path),
  render(asset, element, context) {
    const img = document.createElement('img');
    img.src = context.url(asset.path);
    img.alt = asset.path;
    img.className = 'art';
    element.append(img);
  },
  describe(asset, context) {
    const info = context.imageInfo(asset.path);
    return { text: `Image${info ? `, ${info.width}x${info.height}` : ''}`, preview: asset.path, ...info };
  },
  validate() { return []; },
};

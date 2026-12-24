export default {
  id: 'audio',
  match: (asset) => /\.(wav|mp3|ogg|flac)$/i.test(asset.path),
  render(asset, element, context) {
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.src = context.url(asset.path);
    element.append(audio);
  },
  describe(asset, context) {
    return { text: `Audio file, ${context.size(asset.path)} bytes` };
  },
  validate() { return []; },
};

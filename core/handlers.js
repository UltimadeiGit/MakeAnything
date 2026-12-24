// Asset handlers: built in, plus a project's own in design/handlers. A handler has a human side
// (render, run in the browser) and an agent side (describe, run here).
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import image from './handlers/image.js';
import audio from './handlers/audio.js';
import text from './handlers/text.js';
import spriteStrip from './handlers/sprite-strip.js';
import { parseTables, setTable } from './mini-toml.js';
import { codeTrusted } from './trust.js';

const BUILT_IN = [spriteStrip, image, audio, text];

export function pngInfo(buffer) {
  if (buffer.length < 24 || buffer.toString('latin1', 1, 4) !== 'PNG') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

export function handlerContext(p) {
  const manifestPath = p.config.handlers?.['sprite-strip']?.manifest;
  let cached;
  return {
    store: p.store,
    config: p.config,
    imageInfo(rel) {
      return p.store.exists(rel) && /\.png$/i.test(rel) ? pngInfo(p.store.readBuffer(rel)) : null;
    },
    size: (rel) => (p.store.exists(rel) ? p.store.stat(rel).size : 0),
    manifest() {
      if (!manifestPath) return null;
      if (!cached) cached = p.store.exists(manifestPath) ? parseTables(p.store.read(manifestPath)) : {};
      return cached;
    },
    setManifest(name, values) {
      p.store.write(manifestPath, setTable(p.store.exists(manifestPath) ? p.store.read(manifestPath) : '', name, values));
      cached = null;
    },
  };
}

export async function loadHandlers(p) {
  const own = [];
  for (const f of p.store.list(p.p('handlers'))) {
    // It would run in the tab that can sign, so it has to have been signed for.
    if (!/\.m?js$/.test(f) || !codeTrusted(p, f)) continue;
    const stamp = p.store.stat(f).mtimeMs;
    const handler = (await import(`${pathToFileURL(p.store.abs(f))}?v=${stamp}`)).default;
    own.push({ ...handler, _source: f });
  }
  return [...own, ...BUILT_IN];
}

export const handlerFor = (handlers, asset, context) => handlers.find((h) => h.match(asset, context));

// A built-in handler's file, for the browser to import; a project's is served from its own path.
export function builtInHandlerFile(id) {
  const url = new URL(`./handlers/${id}.js`, import.meta.url);
  return fs.existsSync(url) ? url : null;
}

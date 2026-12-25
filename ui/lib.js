// The small things every view uses. No framework: a project's agents should be able to extend this
// without learning one.
import { icon } from './icons.js';

export { icon };

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden' || k === 'autofocus' || k === 'multiple') el[k] = !!v;
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child.nodeType ? child : String(child));
  }
  return el;
}

// The token to sign with lives only in this variable. Reloading the page locks your key again.
let token = null;
export const setToken = (t) => { token = t; };
export const hasToken = () => !!token;

async function request(method, url, body, raw) {
  const res = await fetch(url, {
    method,
    headers: { ...(body && !raw ? { 'content-type': 'application/json' } : {}), ...(token ? { 'x-mk-token': token } : {}) },
    body: raw ? body : body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error || `${res.status}`);
    e.code = data.code;
    throw e;
  }
  return data;
}
export const get = (url) => request('GET', url);
export const post = (url, body) => request('POST', url, body || {});
export const upload = (url, file) => request('POST', url, file, true);

export function toast(text, kind) {
  const el = h('div', { class: `toast ${kind || ''}` }, text);
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 6000 : 2600);
}

export const state = { data: null, rerender: () => {}, rearrange: () => {}, reload: async () => {} };

// How the window is arranged, remembered on this machine and not in the repo.
const PREFS = 'mk.prefs';
const heldPrefs = (() => {
  try { return JSON.parse(localStorage.getItem(PREFS)) || {}; } catch { return {}; }
})();
export const prefs = {
  graphOpen: true,
  graphWidth: Math.round(Math.max(360, (innerWidth - 212) * 0.46)),
  navSmall: false,
  ...heldPrefs,
  set(key, value) {
    this[key] = value;
    const { set, ...plain } = this;
    localStorage.setItem(PREFS, JSON.stringify(plain));
  },
};

// An operation. If it needs your key, it asks you to unlock it and tries again.
export async function op(name, args, { done } = {}) {
  return act(() => post(`/api/op/${name}`, args), { done });
}

export async function act(fn, { done } = {}) {
  try {
    const out = await fn();
    if (done) toast(done);
    await state.reload();
    return out;
  } catch (e) {
    if (e.code === 'locked') {
      if (await askUnlock()) return act(fn, { done });
      return null;
    }
    toast(e.message, 'error');
    return null;
  }
}

export function closeModal() {
  const m = document.getElementById('modal');
  m.hidden = true;
  m.replaceChildren();
}

export function showModal(...content) {
  const m = document.getElementById('modal');
  m.replaceChildren(h('div', { class: 'dialog', role: 'dialog', 'aria-modal': 'true' }, ...content));
  m.hidden = false;
  m.querySelector('input, select, textarea, button')?.focus();
}

export function askUnlock() {
  return new Promise((resolve) => {
    const { humans, localIdentities, project } = state.data;
    const finish = (ok) => {
      closeModal();
      resolve(ok);
    };
    const cancel = h('button', { type: 'button', onclick: () => finish(false) }, 'Cancel');
    const problem = h('div', { class: 'error', hidden: true });
    const fail = (e) => {
      problem.textContent = e.message;
      problem.hidden = false;
    };
    if (!humans.length) {
      // A key belongs to a person, so one made for another project is offered first.
      const mine = h('select', {}, localIdentities.map((x) => h('option', { value: x }, x)), h('option', { value: '' }, 'Make a new key'));
      const id = h('input', { autocomplete: 'username', placeholder: 'ada', required: true });
      const name = h('input', { autocomplete: 'name', placeholder: 'Ada Lovelace' });
      const pass = h('input', { type: 'password', required: true });
      const idField = h('label', { class: 'field' }, 'Short id', id);
      const passLabel = h('span', {});
      const submit = h('button', { class: 'primary', type: 'submit' });
      const sync = () => {
        const reuse = !!mine.value;
        idField.hidden = reuse;
        id.required = !reuse;
        pass.minLength = reuse ? 0 : 8;
        pass.autocomplete = reuse ? 'current-password' : 'new-password';
        passLabel.textContent = reuse ? `Passphrase for ${mine.value}` : 'Passphrase (at least 8 characters)';
        submit.textContent = reuse ? 'Use this key' : 'Create my key';
      };
      mine.addEventListener('change', sync);
      sync();
      showModal(h('form', { class: 'stack big', onsubmit: async (e) => {
        e.preventDefault();
        try {
          const out = await post('/api/identity', { id: mine.value || id.value.trim(), name: name.value.trim(), passphrase: pass.value });
          setToken(out.token);
          await state.reload();
          finish(true);
          showRootKey(out.rootKey);
        } catch (err) { fail(err); }
      } },
      h('h2', {}, `You'd be the first owner of ${project.name}`),
      h('p', {}, 'Your signature is what agents can\'t fake. It marks what a human decided: verdicts, bound text and approvals. Your private key stays on this machine, encrypted with this passphrase.'),
      localIdentities.length ? h('label', { class: 'field' }, 'Key', mine) : null,
      idField, h('label', { class: 'field' }, 'Name', name),
      h('label', { class: 'field' }, passLabel, pass), problem,
      h('div', { class: 'row' }, submit, cancel)));
      return;
    }
    const known = humans.filter((x) => localIdentities.includes(x.id));
    if (!known.length) {
      showModal(h('h2', {}, 'No key for this project on this machine'),
        h('p', {}, `This project's people are ${humans.map((x) => x.id).join(', ')}. Run `, h('code', {}, 'mk human create YOUR_ID'), ' in a terminal, and ask an owner to add you.'),
        h('div', { class: 'row' }, cancel));
      return;
    }
    const who = h('select', {}, known.map((x) => h('option', { value: x.id }, x.name || x.id)));
    const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    showModal(h('form', { class: 'stack big', onsubmit: async (e) => {
      e.preventDefault();
      try {
        const out = await post('/api/unlock', { id: who.value, passphrase: pass.value });
        setToken(out.token);
        await state.reload();
        finish(true);
      } catch (err) { fail(err); }
    } },
    h('h2', {}, 'Unlock your key to sign'),
    h('p', {}, 'This tab keeps it unlocked until you reload or lock it.'),
    known.length > 1 ? h('label', { class: 'field' }, 'Who', who) : null,
    h('label', { class: 'field' }, 'Passphrase', pass), problem,
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, 'Unlock'), cancel)));
    setTimeout(() => pass.focus());
  });
}

function showRootKey(key) {
  showModal(h('h2', {}, 'Your key is ready'),
    h('p', {}, 'In CI, set this as the variable MAKEANYTHING_ROOT_KEY. It stops an agent from replacing the roster and its first owner together.'),
    h('textarea', { class: 'code', readonly: true, rows: 4, value: key }),
    h('div', { class: 'row' }, h('button', { class: 'primary', onclick: closeModal }, 'Done')));
}

// --- text ----------------------------------------------------------------------------------------

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function inline(text, flagged) {
  return esc(text)
    .replace(/&lt;bound id="([\w-]+)"&gt;/g, (_, id) => `<mark class="bound${flagged.has(id) ? ' desync' : ''}" data-binding="${id}" tabindex="0">`)
    .replace(/&lt;\/bound&gt;/g, '</mark>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
}

// A little Markdown, escaped first so that nothing in a file can run here.
export function prose(text, { flagged = new Set() } = {}) {
  const lines = String(text || '').split('\n');
  const out = [];
  let para = [];
  let list = null;
  let open = null;
  const balance = (html) => {
    let s = open ? `<mark class="bound${flagged.has(open) ? ' desync' : ''}" data-binding="${open}">${html}` : html;
    const all = [...s.matchAll(/<mark class="bound[^"]*" data-binding="([\w-]+)"|<\/mark>/g)];
    const last = all.at(-1);
    if (last && last[1]) {
      open = last[1];
      s += '</mark>';
    } else if (last) open = null;
    return s;
  };
  const flush = () => {
    if (para.length) out.push(`<p>${balance(inline(para.join('\n'), flagged))}</p>`);
    para = [];
    if (list) out.push(`</${list}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      flush();
      const body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) body.push(lines[i]);
      out.push(`<pre>${esc(body.join('\n'))}</pre>`);
    } else if (/^\s*$/.test(line)) flush();
    else if (/^#{1,6} /.test(line)) {
      flush();
      out.push(`<h4>${balance(inline(line.replace(/^#+ /, '').replace(/\s*\{#[\w-]+\}\s*$/, ''), flagged))}</h4>`);
    } else if (/^\|.*\|\s*$/.test(line)) {
      flush();
      const rows = [];
      for (; i < lines.length && /^\|.*\|\s*$/.test(lines[i]); i++) rows.push(lines[i]);
      i--;
      out.push(`<table>${rows.filter((r) => !/^\|[\s:|-]+\|\s*$/.test(r)).map((r, n) => `<tr>${r.trim().slice(1, -1).split('|').map((c) => `<${n ? 'td' : 'th'}>${inline(c.trim(), flagged)}</${n ? 'td' : 'th'}>`).join('')}</tr>`).join('')}</table>`);
    } else if (/^\s*([-*]|\d+\.) /.test(line)) {
      if (para.length) flush();
      const want = /^\s*\d+\./.test(line) ? 'ol' : 'ul';
      if (list !== want) {
        if (list) out.push(`</${list}>`);
        out.push(`<${want}>`);
        list = want;
      }
      // An item's indented lines belong to it, so a passage bound across them stays in one piece.
      const parts = [line.replace(/^\s*([-*]|\d+\.) /, '')];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]) && !/^\s*([-*]|\d+\.) /.test(lines[i + 1])) parts.push(lines[++i].trim());
      out.push(`<li>${balance(inline(parts.join(' '), flagged))}</li>`);
    } else para.push(line.trim());
  }
  flush();
  return h('div', { class: 'prose', html: out.join('') });
}

// Where a piece of text selected on the page is in the source, which has markup the page doesn't.
export function locate(raw, selected) {
  const plain = [];
  const map = [];
  for (let i = 0; i < raw.length; i++) {
    const tag = raw.slice(i).match(/^<\/?bound[^>]*>/);
    if (tag) {
      i += tag[0].length - 1;
      continue;
    }
    const c = raw[i];
    if (c === '*' || c === '`') continue;
    if (/\s/.test(c)) {
      if (plain.at(-1) === ' ') continue;
      plain.push(' ');
    } else plain.push(c);
    map.push(i);
  }
  const needle = selected.replace(/\s+/g, ' ').trim();
  const at = plain.join('').indexOf(needle);
  if (!needle || at < 0) return null;
  let start = map[at];
  let end = map[at + needle.length - 1] + 1;
  // Take in markup touching either end, so that a tag never lands inside a pair of **.
  while (start > 0 && /[*`]/.test(raw[start - 1])) start--;
  while (end < raw.length && /[*`]/.test(raw[end])) end++;
  return raw.slice(start, end);
}

export function diffView(text) {
  return h('div', { class: 'diff' }, String(text || '(no changes)').split('\n').map((line) => {
    let cls = '';
    if (/^(diff --git|index |--- |\+\+\+ )/.test(line)) cls = 'meta';
    else if (line.startsWith('@@')) cls = 'hunk';
    else if (line.startsWith('+')) cls = 'add';
    else if (line.startsWith('-')) cls = 'del';
    return h('div', { class: cls }, line || ' ');
  }));
}

// --- assets --------------------------------------------------------------------------------------

const handlerModules = new Map();
// The version is the file's age, so a picture is only fetched again when it has changed.
export const assetUrl = (asset, path = asset.path) => `/asset?path=${encodeURIComponent(path)}&v=${asset.version ?? Date.now()}`;

export function renderAsset(asset, element, opts = {}) {
  if (!handlerModules.has(asset.handler)) handlerModules.set(asset.handler, import(`/handlers/${asset.handler}.js`));
  handlerModules.get(asset.handler).then((m) => {
    m.default.render(asset, element, { url: (p) => assetUrl(asset, p), animate: opts.animate !== false });
  }).catch((e) => { element.textContent = e.message; });
  return element;
}

export function classChip(cls) {
  const names = { real: 'real', placeholder: 'placeholder', 'design-only': 'design only' };
  return h('span', { class: `chip ${cls}` }, names[cls] || cls);
}

// Puts a file in a slot, asking what it is.
export function askUpload(node, slot, file, { target, isStrip, currentWidth } = {}) {
  const cls = h('select', {},
    h('option', { value: 'real' }, 'Real: the game\'s own file, updates both ways'),
    h('option', { value: 'placeholder' }, 'Placeholder: copied to the game, one way'));
  const origin = h('select', {},
    h('option', { value: 'human' }, 'Made by a person'), h('option', { value: 'ai' }, 'AI-generated'), h('option', { value: 'unknown' }, 'Not sure'));
  const width = h('input', { type: 'number', min: 1, value: currentWidth || '', placeholder: 'frame width in pixels' });
  showModal(h('h2', {}, `Put ${file.name} in ${node}'s ${slot} slot`),
    target ? h('p', {}, 'It goes to ', h('code', {}, target), '. Anything it replaces moves to the design library.') : null,
    h('label', { class: 'field' }, 'What is this?', cls), h('label', { class: 'field' }, 'Where did it come from?', origin),
    isStrip ? h('label', { class: 'field' }, 'Frame width (this updates the manifest too)', width) : null,
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: async () => {
        const url = `/api/upload?node=${encodeURIComponent(node)}&slot=${encodeURIComponent(slot)}&class=${cls.value}&origin=${origin.value}&name=${encodeURIComponent(file.name)}${isStrip && width.value ? `&width=${width.value}` : ''}`;
        closeModal();
        await act(() => upload(url, file), { done: `${file.name} is in the ${slot} slot` });
      } }, 'Upload'),
      h('button', { onclick: closeModal }, 'Cancel')));
}

export function pickFile(onFile, accept) {
  const input = h('input', { type: 'file', accept, onchange: () => input.files[0] && onFile(input.files[0]) });
  input.click();
}

export function dropTarget(el, onFile) {
  el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drop-on'); });
  el.addEventListener('dragleave', () => el.classList.remove('drop-on'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('drop-on');
    if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]);
  });
  return el;
}

export const nodeLink = (id) => `#/node/${encodeURIComponent(id)}`;
export const writerLabel = { human: 'people only', agent: 'agents', any: 'anyone' };
// Checked for colour blindness and against the background with a palette validator. The order is fixed,
// and each kind keeps its colour by its place in the schema. A ninth kind is grey, not a made-up hue.
const KIND_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#008300', '#9085e9', '#e66767'];
export const kindColor = (id) => {
  const at = state.data?.kinds.findIndex((k) => k.id === id) ?? -1;
  return KIND_COLORS[at] || '#8b8d93';
};

// Just enough TOML for a manifest of [name] tables holding numbers and lists of numbers, edited
// in place so that the rest of a file that a person or tool wrote stays as it was.
export function parseTables(text) {
  const tables = {};
  let now = null;
  for (const line of text.split('\n')) {
    const head = line.match(/^\[([^\[\]]+)\]\s*$/);
    if (head) {
      now = {};
      tables[head[1]] = now;
      continue;
    }
    const pair = line.match(/^(\w+)\s*=\s*(.+)$/);
    if (now && pair) {
      try {
        now[pair[1]] = JSON.parse(pair[2]);
      } catch {
        now[pair[1]] = pair[2];
      }
    }
  }
  return tables;
}

export function setTable(text, name, values) {
  const all = text.split('\n');
  const start = all.findIndex((l) => l.trim() === `[${name}]`);
  const pairs = (v) => Object.entries(v).map(([k, x]) => `${k} = ${JSON.stringify(x).replace(/,/g, ', ')}`);
  if (start < 0) return `${text.replace(/\n*$/, '')}\n\n[${name}]\n${pairs(values).join('\n')}\n`;
  let end = start + 1;
  while (end < all.length && !/^\[/.test(all[end])) end++;
  const body = all.slice(start + 1, end);
  const left = { ...values };
  const kept = body.map((line) => {
    const pair = line.match(/^(\w+)\s*=/);
    if (pair && pair[1] in left) {
      const out = pairs({ [pair[1]]: left[pair[1]] })[0];
      delete left[pair[1]];
      return out;
    }
    return line;
  });
  const at = kept.findLastIndex((l) => l.trim());
  kept.splice(at + 1, 0, ...pairs(left));
  return [...all.slice(0, start + 1), ...kept, ...all.slice(end)].join('\n');
}

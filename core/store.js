// All file access goes through here, so that a later cloud deployment has one layer to replace.
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  constructor(root) {
    this.root = path.resolve(root);
  }

  // Every path is relative to the repo, and may not leave it.
  abs(rel) {
    const abs = path.resolve(this.root, rel);
    const back = path.relative(this.root, abs);
    if (back === '..' || back.startsWith(`..${path.sep}`) || path.isAbsolute(back)) throw new Error(`${rel} is outside the project`);
    return abs;
  }

  exists(rel) { return fs.existsSync(this.abs(rel)); }
  read(rel) { return fs.readFileSync(this.abs(rel), 'utf8').replace(/\r\n?/g, '\n'); }
  readBuffer(rel) { return fs.readFileSync(this.abs(rel)); }
  stat(rel) { return fs.statSync(this.abs(rel)); }

  // Written to the side and renamed, so that a watcher or an agent never reads half a file.
  write(rel, data) {
    const abs = this.abs(rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const half = `${abs}.${process.pid}.tmp`;
    fs.writeFileSync(half, data);
    fs.renameSync(half, abs);
  }

  remove(rel) { fs.rmSync(this.abs(rel), { recursive: true, force: true }); }

  move(from, to) {
    const target = this.abs(to);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(this.abs(from), target);
  }

  copy(from, to) { this.write(to, this.readBuffer(from)); }

  // Every file below a folder, as repo-relative paths with forward slashes, sorted.
  list(dir, { skip = [] } = {}) {
    const out = [];
    const walk = (rel) => {
      const abs = this.abs(rel);
      if (!fs.existsSync(abs)) return;
      for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
        const child = rel ? `${rel}/${entry.name}` : entry.name;
        if (skip.includes(entry.name) || entry.name === '.git') continue;
        if (entry.isDirectory()) walk(child);
        else if (!entry.name.endsWith('.tmp')) out.push(child);
      }
    };
    walk(dir);
    return out.sort();
  }

  dirs(dir) {
    const abs = this.abs(dir);
    if (!fs.existsSync(abs)) return [];
    return fs.readdirSync(abs, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  }
}

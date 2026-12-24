#!/usr/bin/env node
// Stands in for an agent in tests. It repeats what it was told, so tests can see what that was.
import fs from 'node:fs';
const prompt = fs.readFileSync(0, 'utf8');
const message = prompt.split('## Their message')[1] || '';
const edit = message.match(/EDIT (\S+) (.+)=>(.+)/);
if (edit) fs.writeFileSync(edit[1], fs.readFileSync(edit[1], 'utf8').replace(edit[2], edit[3]));
if (message.includes('SLOW')) {
  process.stdout.write('Thinking...');
  await new Promise((r) => { setTimeout(r, 20000); });
}
process.stdout.write(prompt);

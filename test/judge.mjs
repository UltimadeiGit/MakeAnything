#!/usr/bin/env node
// Stands in for an agent in tests. It answers from what the prompt says, as set by JUDGE_SCRIPT.
import fs from 'node:fs';
const prompt = fs.readFileSync(0, 'utf8');
if (process.env.JUDGE_PROMPT_TO) fs.writeFileSync(process.env.JUDGE_PROMPT_TO, prompt);
const mode = process.env.JUDGE_SCRIPT || 'flag-if-break';
const refs = [...prompt.split('## Your answer')[1].matchAll(/`([\w-]+#[\w-]+)`/g)].map((m) => m[1]);
const files = prompt.match(/^Files changed: (.*)$/m)[1].split(', ');
if (mode === 'garbage') console.log('I think it is probably fine.');
else if (mode === 'fail') process.exit(3);
else if (mode === 'lazy' && !prompt.includes('Your last answer had problems')) console.log(JSON.stringify([{ binding: refs[0], verdict: 'clear', why: 'short' }]));
else {
  const broke = prompt.split('## The change')[1].includes('BREAK');
  console.log(`Here is what I found.\n${JSON.stringify(refs.map((binding) => (broke
    ? { binding, verdict: 'flag', why: 'The change makes the dash ignore letting go.', files: mode === 'invent' ? ['no/such/file'] : files }
    : { binding, verdict: 'clear', why: 'The change only renames a variable in the sword file.' })))}`);
}

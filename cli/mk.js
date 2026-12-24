#!/usr/bin/env node
import { main } from '../core/cli.js';

main(process.argv.slice(2)).then((code) => { process.exitCode = code || 0; }, (e) => {
  console.error(`mk: ${e.message}`);
  process.exitCode = 1;
});

// Run every *.test.mjs in-process (node:test spawns child processes with --test, which some sandboxes block).
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const dir = new URL('../test/', import.meta.url);
const files = fs.readdirSync(dir).filter(name => name.endsWith('.test.mjs')).sort();
for (const file of files) await import(new URL(file, dir).href);

#!/usr/bin/env node
// Runs the test files with Node's built-in runner.
//
//   node scripts/test.mjs             every test file
//   node scripts/test.mjs scan pull   only files whose name contains "scan" or "pull"
//
// Arguments that start with a dash are passed on to `node --test`.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const words = args.filter((arg) => !arg.startsWith('-'));
const passedOn = args.filter((arg) => arg.startsWith('-'));

const files = readdirSync(path.join(root, 'test'))
  .filter((name) => name.endsWith('.test.mjs'))
  .filter((name) => words.length === 0 || words.some((word) => name.includes(word)))
  .sort()
  .map((name) => path.join('test', name));

if (files.length === 0) {
  console.error('No test file matches.');
  process.exit(1);
}

const reporter = passedOn.some((arg) => arg.startsWith('--test-reporter')) ? [] : ['--test-reporter=spec'];
const child = spawn(process.execPath, ['--test', ...reporter, ...passedOn, ...files], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'inherit'],
});

let tail = '';
child.stdout.on('data', (chunk) => {
  process.stdout.write(chunk);
  tail = (tail + chunk).slice(-4000);
});
child.on('close', (code) => {
  const pick = (label) => (new RegExp(`^[#ℹ] ${label} (\\d+)`, 'm').exec(tail) ?? [])[1] ?? '?';
  const summary = `${pick('pass')} of ${pick('tests')} tests passed, ${pick('fail')} failed, ${pick('skipped')} skipped`;
  console.log(code === 0 ? `OK: ${summary}` : `FAILED: ${summary}`);
  process.exit(code ?? 1);
});

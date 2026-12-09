import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMMANDS } from '../src/cli/commands.mjs';
import { GLOBAL_OPTIONS } from '../src/core/args.mjs';
import { REPLACEMENTS } from '../src/scan/replacements.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PAGES = ['README', 'what-base44-exports-leave-behind', 'method', 'data', 'files', 'users-and-sign-in', 'replacement-map', 'access-rules',
  'sandbox-mode', 'cutover', 'gotchas', 'case-study', 'for-non-developers', 'safety-and-privacy', 'faq', 'commands'];
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const script = (name, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', name), ...args], { encoding: 'utf8' });

/** Every Markdown file a reader of the repository meets. */
function markdownFiles() {
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const at = path.join(dir, name);
      if (statSync(at).isDirectory()) walk(at);
      else if (name.endsWith('.md')) found.push(at);
    }
  };
  for (const dir of ['docs', 'templates', 'skills']) walk(path.join(ROOT, dir));
  for (const name of readdirSync(ROOT)) if (name.endsWith('.md')) found.push(path.join(ROOT, name));
  return found;
}
/** The anchors a page offers: its headings the way GitHub names them, and its `<a id>` marks. */
function anchorsOf(text) {
  const anchors = new Set([...text.matchAll(/<a id="([^"]+)"><\/a>/g)].map((found) => found[1]));
  for (const [, heading] of text.replace(/```[\s\S]*?```/g, '').matchAll(/^#{1,6} +(.+)$/gm)) {
    anchors.add(heading.trim().toLowerCase().replace(/[`*_]/g, '').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-'));
  }
  return anchors;
}

test('the docs folder holds exactly the pages of the playbook', () => {
  assert.deepEqual(readdirSync(path.join(ROOT, 'docs')).filter((name) => name.endsWith('.md')).sort(), PAGES.map((name) => `${name}.md`).sort());
  const index = read('docs', 'README.md');
  for (const page of PAGES.filter((name) => name !== 'README')) assert.ok(index.includes(`](${page}.md)`), `docs/README.md does not link ${page}.md`);
});

test('every relative link leads to a file, and to a heading that is there', () => {
  const files = markdownFiles();
  assert.ok(files.length >= 30, `${files.length} files`);
  let checked = 0;
  for (const file of files) {
    const text = readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const [to, anchor] = target.split('#');
      const at = to === '' ? file : path.resolve(path.dirname(file), to);
      const from = path.relative(ROOT, file);
      assert.ok(existsSync(at), `${from} links to ${target}, which is not there`);
      if (anchor !== undefined && at.endsWith('.md')) assert.ok(anchorsOf(readFileSync(at, 'utf8')).has(anchor), `${from} links to ${target}, and that page has no such heading`);
      checked += 1;
    }
  }
  assert.ok(checked >= 80, `${checked} links`);
});

test('the replacement map has a place for every service the scan reports', () => {
  const anchors = anchorsOf(read('docs', 'replacement-map.md'));
  for (const [key, entry] of Object.entries(REPLACEMENTS)) {
    assert.ok(anchors.has(key), `no <a id="${key}"></a> in docs/replacement-map.md`);
    assert.ok(entry.doc.endsWith(`docs/replacement-map.md#${key}`), entry.doc);
  }
});

test('the command page is generated from the commands and names every flag', () => {
  const check = script('gen-command-docs.mjs', '--check');
  assert.equal(check.status, 0, check.stdout + check.stderr);
  const page = read('docs', 'commands.md');
  assert.match(page, /<!-- commands:start -->[\s\S]+<!-- commands:end -->/);
  for (const [name, spec] of Object.entries(COMMANDS)) {
    assert.ok(page.includes(`## base44-exit ${spec.usage}`), name);
    assert.ok(page.includes(spec.summary), `${name}: summary`);
    for (const flag of Object.keys(spec.options)) assert.ok(page.includes(`\`--${flag}`), `${name} --${flag}`);
    for (const example of spec.examples ?? []) assert.ok(page.includes(example), example);
  }
  for (const flag of Object.keys(GLOBAL_OPTIONS)) assert.ok(page.includes(`\`--${flag}`), `--${flag}`);
  for (const name of ['BASE44_EXIT_DOOR_URL', 'BASE44_EXIT_DOOR_KEY', 'BASE44_ACCESS_TOKEN', 'BASE44_APP_ID', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY']) {
    assert.ok(page.includes(name), name);
  }
});

test('a command page that fell behind the commands is noticed', async () => {
  const { renderCommands, withCommands } = await import('../scripts/gen-command-docs.mjs');
  const page = read('docs', 'commands.md');
  assert.equal(withCommands(page, renderCommands(COMMANDS)), page);
  const other = { ...COMMANDS, scan: { ...COMMANDS.scan, summary: 'Something else' } };
  assert.notEqual(withCommands(page, renderCommands(other)), page);
  assert.match(withCommands(page, renderCommands(other)), /Something else/);
  assert.throws(() => withCommands('no marks here', 'x'), /commands:start/);
  assert.throws(() => withCommands('<!-- commands:end --> in the wrong order <!-- commands:start -->', 'x'), /commands:start/);
});

test('the skill references are in line with the docs', () => {
  const check = script('sync-skill-references.mjs', '--check');
  assert.equal(check.status, 0, check.stdout + check.stderr);
});

test('nothing promises what the tool cannot keep', () => {
  for (const file of markdownFiles()) {
    const text = readFileSync(file, 'utf8');
    for (const phrase of [/one[- ]click/i, /zero code changes/i, /100\s?%/, /\bseamless/i, /\beffortless/i, /guarantee[ds]? (?:that|no|zero)/i]) {
      assert.doesNotMatch(text, phrase, path.relative(ROOT, file));
    }
  }
});

test('what is said about Base44 carries the date it was read', () => {
  for (const page of ['what-base44-exports-leave-behind', 'data', 'access-rules', 'files', 'faq']) {
    assert.match(read('docs', `${page}.md`), /8 December 2026/, page);
  }
  assert.match(read('docs', 'what-base44-exports-leave-behind.md'), /not affiliated with Base44/);
});

test('the case study carries the real figures and no name', () => {
  const page = read('docs', 'case-study.md');
  for (const figure of ['214', '204', '28', '272', '79,925', '6,169', '6,170', '177', '102 MB', '19 November', '1,893']) assert.ok(page.includes(figure), figure);
  assert.match(page, /a production multi-tenant B2B app/);
  assert.match(page, /^## What went wrong$/m);
});

test('the routes out of Base44 are compared in one table', () => {
  const page = read('docs', 'what-base44-exports-leave-behind.md');
  const header = page.split('\n').find((line) => line.startsWith('| Route'));
  assert.ok(header, 'a table that starts with "| Route"');
  for (const column of ['Code', 'Records', 'Users', 'Files', 'Secret values', 'Automations']) assert.ok(header.includes(`| ${column} `), column);
  for (const route of ['Code as a zip', 'GitHub sync', '`base44 eject`', 'CSV', 'Apps API', 'The door']) assert.ok(page.includes(`| ${route} |`), route);
});

test('the cutover page gives every step its check, and the way back', () => {
  const page = read('docs', 'cutover.md');
  assert.match(page, /^## The way back$/m);
  const steps = page.split('\n').filter((line) => /^\| \d+ \|/.test(line));
  assert.ok(steps.length >= 12, `${steps.length} steps`);
  for (const step of steps) assert.ok(step.split('|').length >= 5 && step.split('|')[3].trim() !== '', step);
  assert.match(page, /OUTBOUND_MODE/);
});

test('the access rules page says what the policies file really runs and what really translates', () => {
  const page = readFileSync(path.join(ROOT, 'docs', 'access-rules.md'), 'utf8');
  assert.doesNotMatch(page, /entirely as comments|Nothing in it runs/);
  assert.match(page, /three helper functions/);
  assert.match(page, /open no table/);
  const [translated, rest] = page.split('What does not')[0].split('What translates').slice(1).concat(page.split('What does not')[1]);
  for (const part of ['user_condition', '{{user.data.', '$all', '$nin', '$nor']) assert.ok(translated.includes(part), `${part} is listed as translated`);
  const notTranslated = rest.split('\n## ')[0];
  for (const part of ['user_condition', '{{user.data', '`$all`']) assert.ok(!notTranslated.includes(part), `${part} is not listed as untranslated`);
  assert.match(notTranslated, /operator/);
  assert.match(page, /auth\.jwt\(\)/, 'says where the email in a policy comes from');
  assert.doesNotMatch(page, /Nobody had noticed/);
});

test('no page tells a reader to fetch the tool from npm by its bare name', () => {
  // Until the package is published under this name, `npx base44-exit` fails, or runs whatever
  // somebody else publishes under it. Commands are written as `base44-exit …`, after the install
  // the README shows.
  const files = ['README.md', 'examples/sample-app/README.md', 'templates/AGENTS.md', 'skills/base44-exit/SKILL.md',
    ...readdirSync(path.join(ROOT, 'docs')).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`),
    ...readdirSync(path.join(ROOT, 'skills', 'base44-exit', 'references')).map((name) => `skills/base44-exit/references/${name}`)];
  for (const file of files) {
    assert.doesNotMatch(readFileSync(path.join(ROOT, file), 'utf8'), /npx base44-exit/, file);
  }
  assert.match(readFileSync(path.join(ROOT, 'docs', 'README.md'), 'utf8'), /Commands are written as `base44-exit/);
});

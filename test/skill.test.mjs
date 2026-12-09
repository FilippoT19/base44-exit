import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMMANDS } from '../src/cli/commands.mjs';
import { VERSION } from '../src/version.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SKILL_DIR = path.join(ROOT, 'skills', 'base44-exit');
const REFERENCES = ['replacement-map', 'data', 'files', 'users-and-sign-in', 'access-rules', 'sandbox-mode', 'cutover', 'gotchas', 'commands'];
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const hasDocs = existsSync(path.join(ROOT, 'docs', 'commands.md'));

function skill() {
  const text = read('skills', 'base44-exit', 'SKILL.md');
  const parts = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  assert.ok(parts, 'SKILL.md starts with a block between --- lines');
  const front = Object.fromEntries(parts[1].split('\n').map((line) => /^([a-z-]+):\s*(.*)$/.exec(line)?.slice(1) ?? assert.fail(`not "key: value": ${line}`)));
  return { text, front, body: parts[2] };
}

test('the skill is named after its folder and says when to use it', () => {
  const { front, text } = skill();
  assert.deepEqual(Object.keys(front), ['name', 'description']);
  assert.equal(front.name, path.basename(SKILL_DIR));
  assert.ok(front.description.length >= 100 && front.description.length <= 1024, `${front.description.length} characters`);
  assert.match(front.description, /^Use when /);
  assert.match(front.description, /Base44/);
  assert.ok(text.split('\n').length < 500, `${text.split('\n').length} lines`);
});

test('the skill holds the rules, the phases and what stays with the human', () => {
  const { body } = skill();
  for (const heading of ['When to use this', 'When not to use it', 'Five rules that are never broken', 'What belongs to the human', 'The phases', 'The commands', 'Reference files']) {
    assert.match(body, new RegExp(`^## ${heading}$`, 'm'), heading);
  }
  for (const phase of ['Prepare', 'Foundations', 'Area by area', 'Dress rehearsal', 'Cutover']) assert.match(body, new RegExp(`^### \\d\\. ${phase}$`, 'm'), phase);
  // each phase closes with a check
  assert.equal(body.match(/^\*\*Check before going on:\*\*/gm)?.length, 5);
  // the eight steps of an area
  for (const step of ['Area card', 'Decisions', 'Schema', 'Data', 'Logic', 'Pages', 'Side-by-side test', 'Acceptance']) assert.match(body, new RegExp(`^\\d\\. \\*\\*${step}`, 'm'), step);
  assert.match(body, /--json/);
});

test('every command the skill names is a real one', () => {
  const { body } = skill();
  const named = new Set([...body.matchAll(/base44-exit ([a-z]+)/g)].map((found) => found[1]));
  assert.ok(named.size >= 8, [...named].join(' '));
  for (const name of named) assert.ok(name in COMMANDS, `base44-exit ${name}`);
  for (const name of Object.keys(COMMANDS)) assert.ok(named.has(name), `the skill does not mention ${name}`);
});

test('the links of the skill lead to its reference files, one level down', () => {
  const { body } = skill();
  const links = [...body.matchAll(/\]\(([^)\s]+)\)/g)].map((found) => found[1]).filter((link) => !/^https?:/.test(link));
  assert.deepEqual([...new Set(links)].sort(), REFERENCES.map((name) => `references/${name}.md`).sort());
});

test('the reference files are there and match the docs', { skip: hasDocs ? false : 'the docs are written in the next task' }, () => {
  assert.deepEqual(readdirSync(path.join(SKILL_DIR, 'references')).sort(), REFERENCES.map((name) => `${name}.md`).sort());
  const check = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'sync-skill-references.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
});

test('the plugin files name the plugin, its version and its author', () => {
  const plugin = JSON.parse(read('.claude-plugin', 'plugin.json'));
  assert.deepEqual(Object.keys(plugin), ['name', 'description', 'version', 'author', 'homepage', 'repository', 'license', 'keywords']);
  assert.equal(plugin.name, 'base44-exit');
  assert.equal(plugin.version, VERSION);
  assert.deepEqual(plugin.author, { name: 'FilippoT19' });
  assert.equal(plugin.repository, 'https://github.com/FilippoT19/base44-exit');
  assert.equal(plugin.license, 'MIT');

  const market = JSON.parse(read('.claude-plugin', 'marketplace.json'));
  assert.equal(market.name, 'base44-exit');
  assert.deepEqual(market.owner, { name: 'FilippoT19' });
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, 'base44-exit');
  assert.equal(market.plugins[0].source, './');
  assert.equal(market.plugins[0].description, plugin.description);
  assert.equal(JSON.parse(read('package.json')).version, VERSION);
});

test('the reference files can be brought in line with the docs, and a stale one is noticed', async (t) => {
  const { syncReferences } = await import('../scripts/sync-skill-references.mjs');
  const { mkdtemp, mkdir, writeFile, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(path.join(tmpdir(), 'b44x-sync-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'docs'));
  for (const name of REFERENCES) {
    await writeFile(path.join(dir, 'docs', `${name}.md`), `# ${name}\n\nSee [the method](method.md#the-phases), [data](data.md), [the map](./replacement-map.md), `
      + '[a template](../templates/area-card.md), [a picture](assets/scan.svg), [this part](#here) and [the web](https://example.org/x.md).\n');
  }
  const out = path.join(dir, 'skills', 'base44-exit', 'references');

  assert.deepEqual(await syncReferences({ root: dir, check: true }), REFERENCES.map((name) => `${name}.md`).sort(), 'nothing is there yet');
  assert.ok(!existsSync(out), '--check writes nothing');
  assert.deepEqual(await syncReferences({ root: dir }), REFERENCES.map((name) => `${name}.md`).sort());
  assert.deepEqual(await syncReferences({ root: dir, check: true }), []);

  const copy = await readFile(path.join(out, 'cutover.md'), 'utf8');
  assert.match(copy, /^<!-- Generated from docs\/cutover\.md by scripts\/sync-skill-references\.mjs\. Edit that file, not this one\. -->\n\n# cutover\n/);
  // a reference file stays next to the other reference files; anything else is read on GitHub
  assert.match(copy, /\[the method\]\(https:\/\/github\.com\/FilippoT19\/base44-exit\/blob\/main\/docs\/method\.md#the-phases\)/);
  assert.match(copy, /\[data\]\(data\.md\), \[the map\]\(replacement-map\.md\)/);
  assert.match(copy, /\[a template\]\(https:\/\/github\.com\/FilippoT19\/base44-exit\/blob\/main\/templates\/area-card\.md\)/);
  assert.match(copy, /\[a picture\]\(https:\/\/github\.com\/FilippoT19\/base44-exit\/blob\/main\/docs\/assets\/scan\.svg\)/);
  assert.match(copy, /\[this part\]\(#here\) and \[the web\]\(https:\/\/example\.org\/x\.md\)/);

  await writeFile(path.join(dir, 'docs', 'gotchas.md'), '# gotchas, changed\n');
  await writeFile(path.join(out, 'left-over.md'), 'old');
  assert.deepEqual(await syncReferences({ root: dir, check: true }), ['gotchas.md', 'left-over.md']);
  await syncReferences({ root: dir });
  assert.ok(!existsSync(path.join(out, 'left-over.md')), 'a file that has no page any more is removed');
  assert.deepEqual(await syncReferences({ root: dir, check: true }), []);

  await rm(path.join(dir, 'docs', 'data.md'));
  await assert.rejects(syncReferences({ root: dir }), /docs\/data\.md is missing/);
});

test('claude accepts the plugin', { skip: spawnSync('claude', ['--version']).status === 0 ? false : 'the claude command is not installed' }, () => {
  const checked = spawnSync('claude', ['plugin', 'validate', '.', '--strict'], { cwd: ROOT, encoding: 'utf8', timeout: 60_000 });
  assert.equal(checked.status, 0, checked.stdout + checked.stderr);
});

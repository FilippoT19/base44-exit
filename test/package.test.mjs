import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { COMMANDS } from '../src/cli/commands.mjs';
import { VERSION } from '../src/version.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (...parts) => readFileSync(path.join(ROOT, ...parts), 'utf8');
const ESC = '\u001b';

test('the package holds what a user needs and nothing else', () => {
  const ran = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(ran.status, 0, ran.stderr);
  // npm up to version 11 prints a list with one entry; later versions an object keyed by the package's name
  const report = JSON.parse(ran.stdout);
  const pack = Array.isArray(report) ? report[0] : report['base44-exit'];
  const files = pack.files.map((file) => file.path);
  for (const needed of ['README.md', 'LICENSE', 'package.json', 'bin/base44-exit.mjs', 'src/cli/main.mjs', 'examples/sample-app/package.json',
    'examples/mock-base44/server.mjs', 'skills/base44-exit/SKILL.md', 'skills/base44-exit/references/commands.md', 'docs/README.md',
    'docs/assets/scan.svg', 'docs/assets/verify.svg', 'templates/sandbox/outbound.mjs', '.claude-plugin/plugin.json', '.claude-plugin/marketplace.json']) {
    assert.ok(files.includes(needed), `${needed} is not in the package`);
  }
  for (const file of files) {
    assert.doesNotMatch(file, /^(test|scripts|\.github|node_modules|\.superpowers)\//, file);
    assert.doesNotMatch(file, /(^|\/)(\.DS_Store|\.env|package-lock\.json)$|\.tgz$/, file);
  }
  // the README's GIF is for GitHub and npm's page, which shows it from the repository; installs do not need it
  assert.ok(!files.includes('docs/assets/demo.gif'), 'the demo GIF is not in the package');
  assert.ok(pack.size < 1024 * 1024, `the package is ${pack.size} bytes`);
  assert.ok(pack.unpackedSize < 4 * 1024 * 1024, `unpacked it is ${pack.unpackedSize} bytes`);
});

test('the README says what the project is and is not', () => {
  const readme = read('README.md');
  assert.match(readme, /^# base44-exit\n/);
  assert.match(readme, /not affiliated with Base44/);
  assert.match(readme, /\[!\[npm\]\(https:\/\/img\.shields\.io\/npm\/v\/base44-exit\.svg\)\]\(https:\/\/www\.npmjs\.com\/package\/base44-exit\)/);
  assert.match(readme, /^npx base44-exit demo$/m);
  assert.match(readme, /^npx base44-exit scan \.\/my-app$/m);
  assert.match(readme, /^npm install -g base44-exit$/m);
  assert.match(readme, /npx --allow-git=all github:FilippoT19\/base44-exit demo/, 'the route straight from GitHub is still shown');
  // npm 12 and later refuse a package fetched from git unless the command allows it
  for (const [file, text] of [['README.md', readme], ['skills/base44-exit/SKILL.md', read('skills', 'base44-exit', 'SKILL.md')]]) {
    for (const line of text.split('\n').filter((candidate) => /(npx|npm install)[^\n]*github:FilippoT19\/base44-exit/.test(candidate))) {
      assert.match(line, /--allow-git=all[^\n]* github:FilippoT19\/base44-exit/, `${file}: ${line}`);
    }
  }
  assert.match(readme, /npm 12/);
  // claims that have to match the code: where it connects, and which parts are new
  assert.doesNotMatch(readme, /contacts only your Base44 app and your Supabase project/);
  assert.match(readme, /It contacts your Base44 app, the hosts your files are stored on, and your Supabase project, and nothing else\./);
  assert.match(readme, /\| The door, reading page by page, /);
  assert.match(readme, /\| Count checks, the check that joins each page to the one before while records change, /);
  // the moving picture comes first, right under the badges; the still pictures follow further down
  const gif = readme.indexOf('](docs/assets/demo.gif)');
  assert.ok(gif > 0 && gif < readme.indexOf('## Why'), 'the demo GIF is above the first section');
  assert.ok(readme.indexOf('](docs/assets/scan.svg)') > readme.indexOf('npx base44-exit scan ./my-app'), 'the scan picture follows the scan command');
  assert.match(readme, /\]\(docs\/assets\/scan\.svg\)/);
  assert.match(readme, /\]\(docs\/assets\/verify\.svg\)/);
  for (const figure of ['214', '204', '272', '79,925', '6,169']) assert.ok(readme.includes(figure), figure);
  for (const heading of ['## Why', '## Try it in 60 seconds', '## The four steps', "## I don't write code", '## What it does, and what it does not', '## How it compares',
    '## Install', '## Safety and privacy', '## What is proven, and what is not', '## Docs', '## FAQ', '## Roadmap', '## Contributing', '## Licence']) {
    assert.ok(readme.includes(`\n${heading}\n`), heading);
  }
  assert.match(readme, /\/plugin marketplace add FilippoT19\/base44-exit/);
  assert.match(readme, /npx skills add FilippoT19\/base44-exit/);
});

test('every command the README shows is a real command with real options', () => {
  const readme = read('README.md');
  const shown = [...readme.matchAll(/(?:npx (?:github:FilippoT19\/)?)?base44-exit ([a-z]+)((?: +--?[a-z][a-z-]*)*)/g)];
  assert.ok(shown.length >= 10, `${shown.length} commands`);
  const seen = new Set();
  for (const [text, command, flags] of shown) {
    assert.ok(COMMANDS[command], `"${text}": ${command} is not a command`);
    seen.add(command);
    for (const flag of flags.trim().split(/ +/).filter(Boolean)) {
      const name = flag.replace(/^--/, '');
      assert.ok(COMMANDS[command].options[name] || ['json', 'help', 'quiet', 'no-color'].includes(name), `"${text}": ${command} has no ${flag}`);
    }
  }
  for (const command of Object.keys(COMMANDS)) assert.ok(seen.has(command), `the README never shows ${command}`);
});

test('the licence and the community files are there', () => {
  const licence = read('LICENSE');
  assert.match(licence, /^MIT License\n\nCopyright \(c\) 2026 FilippoT19\n/);
  assert.match(licence, /THE SOFTWARE IS PROVIDED "AS IS"/);
  assert.match(read('CHANGELOG.md'), new RegExp(`^## ${VERSION.replaceAll('.', '\\.')}\\b`, 'm'));
  assert.match(read('SECURITY.md'), /security\/advisories\/new/);
  assert.match(read('SECURITY.md'), /never attach/i);
  assert.match(read('CONTRIBUTING.md'), /npm test/);
  assert.match(read('CONTRIBUTING.md'), /real (data|names)/i);
  assert.match(read('CODE_OF_CONDUCT.md'), /Contributor Covenant/);
  for (const file of ['.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/export_layout.yml', '.github/ISSUE_TEMPLATE/config.yml', '.github/pull_request_template.md']) {
    assert.ok(existsSync(path.join(ROOT, file)), file);
  }
  assert.match(read('.github/ISSUE_TEMPLATE/bug_report.yml'), /data file/i);
});

test('CI runs the tests and the demo on every supported Node', () => {
  const ci = read('.github/workflows/ci.yml');
  assert.match(ci, /node-version: \[20, 22, 24\]/);
  assert.match(ci, /runs-on: ubuntu-latest/);
  assert.match(ci, /run: npm ci\n/);
  assert.match(ci, /run: npm test\n/);
  assert.match(ci, /run: node bin\/base44-exit\.mjs demo\n/);
  assert.match(ci, /permissions:\n +contents: read/);
  assert.doesNotMatch(ci, /secrets\./);
});

test('terminal output becomes an image, colours and all', async () => {
  const { ansiToSvg } = await import('../scripts/render-terminal-svg.mjs');
  const svg = ansiToSvg(`${ESC}[32m✓${ESC}[39m Bike  ${ESC}[1m120${ESC}[22m\n${ESC}[2m  a <b> & "c"${ESC}[22m\n\nplain`, { title: 'base44-exit verify' });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /role="img" aria-label="Terminal: base44-exit verify"/);
  assert.match(svg, /<tspan class="green">✓<\/tspan> Bike  <tspan class="bold">120<\/tspan>/);
  assert.match(svg, /<tspan class="dim">  a &lt;b&gt; &amp; "c"<\/tspan>/);
  assert.equal((svg.match(/<text /g) ?? []).length, 4, 'the title, and one text for each line that is not empty');
  assert.ok(!svg.includes(ESC));
  // every line is given its exact length, so that columns line up whatever monospaced face the reader has
  assert.match(svg, /textLength="40" lengthAdjust="spacing"[^>]*>plain<\/text>/);
  assert.match(svg, /textLength="88" lengthAdjust="spacing"[^>]*><tspan class="green">/);
  const taller = ansiToSvg('one\ntwo\nthree\nfour\nfive\nsix', { title: 't' });
  const height = (text) => Number(/ height="(\d+)"/.exec(text)[1]);
  assert.ok(height(taller) > height(ansiToSvg('one', { title: 't' })));
  const wide = (text) => Number(/ width="(\d+)"/.exec(text)[1]);
  assert.ok(wide(ansiToSvg('x'.repeat(100), { title: 't' })) > wide(ansiToSvg('x'.repeat(60), { title: 't' })));
});

test('a colour that is still open at the end of a line carries on to the next', async () => {
  const { ansiToSvg } = await import('../scripts/render-terminal-svg.mjs');
  const svg = ansiToSvg(`${ESC}[33mfirst\nsecond${ESC}[39m third`, { title: 't' });
  assert.match(svg, /<tspan class="yellow">first<\/tspan>/);
  assert.match(svg, /<tspan class="yellow">second<\/tspan> third/);
});

test('a progress line that the terminal writes over shows only what was left standing', async () => {
  const { ansiToSvg } = await import('../scripts/render-terminal-svg.mjs');
  const svg = ansiToSvg(`${ESC}[2m…${ESC}[22m working 1 of 2\r${ESC}[2K${ESC}[2m…${ESC}[22m working 2 of 2\r${ESC}[2K${ESC}[32m✓${ESC}[39m done\nnext`, { title: 't' });
  assert.doesNotMatch(svg, /working/);
  assert.match(svg, /<tspan class="green">✓<\/tspan> done<\/text>/);
  assert.equal((svg.match(/<text /g) ?? []).length, 3);
  // the width is that of what is left standing, not of what was written over
  const width = (text) => Number(/ width="(\d+)"/.exec(text)[1]);
  assert.equal(width(ansiToSvg(`${'x'.repeat(90)}\r${ESC}[2Kshort`, { title: 't' })), width(ansiToSvg('short', { title: 't' })));
});

test('the images in the README are what the tool prints today', () => {
  const check = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'render-terminal-svg.mjs'), '--check'], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stdout + check.stderr);
  for (const name of ['scan', 'verify']) {
    const svg = read('docs', 'assets', `${name}.svg`);
    assert.ok(!svg.includes(ROOT.replace(/\/$/, '')), `${name}.svg holds the path of this folder`);
    assert.ok(!svg.includes(tmpdir()), `${name}.svg holds a temporary path`);
    assert.doesNotMatch(svg, /20\d\d-\d\d-\d\d/, `${name}.svg holds a date`);
  }
  const scan = read('docs', 'assets', 'scan.svg');
  assert.match(scan, /base44-exit scan \.\/my-app/);
  assert.match(scan, /what still depends on Base44/);
  const rows = [...scan.matchAll(/<text x="\d+" y="(\d+)"/g)].map((found) => Number(found[1]));
  assert.equal(rows[1] - rows[0], 38, 'one empty line between the command and what it printed');
  assert.match(scan, /3 entities have no access rules/);
  const verify = read('docs', 'assets', 'verify.svg');
  assert.match(verify, /Verified: 1,906 records in 9 entities/);
  assert.match(verify, /Landing zone/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { main } from '../src/cli/main.mjs';
import { createUi } from '../src/core/ui.mjs';
import { runScan } from '../src/scan/analyze.mjs';
import { openProject } from '../src/scan/project.mjs';
import { renderCsv } from '../src/scan/report/csv.mjs';
import { renderHtml } from '../src/scan/report/html.mjs';
import { renderMarkdown } from '../src/scan/report/markdown.mjs';
import { renderTerminal } from '../src/scan/report/terminal.mjs';
import { fakeIo, sink, tempDir, writeTree } from './support/io.mjs';

const REPO = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const SAMPLE = path.join(REPO, 'examples', 'sample-app');
const NOW = new Date('2026-12-01T12:00:00.000Z');
const REPORT_FILES = ['entities.csv', 'functions.csv', 'pages.csv', 'report.html', 'report.md', 'scan.json'];
const PACKAGE = JSON.stringify({ name: 'shop', dependencies: { '@base44/sdk': '^0.8.6' } });

/** The sample app, scanned from the top folder of this repository. */
const sampleResult = async () => runScan(await openProject(SAMPLE), { now: NOW, cwd: REPO });

const viaJson = (value) => JSON.parse(JSON.stringify(value));
const flat = (text) => text.replace(/\s+/g, ' ');
const rows = (csv) => csv.trimEnd().split('\n');
const lines = (...list) => `${list.join('\n')}\n`;
const part = (text, from, to) => text.slice(text.indexOf(from), to === undefined ? undefined : text.indexOf(to));
const entityFile = (name, properties = { title: { type: 'string' } }, extra = {}) =>
  JSON.stringify({ name, type: 'object', properties, ...extra }, null, 2);

async function scanTree(t, files) {
  const dir = await tempDir(t);
  await writeTree(dir, files);
  return runScan(await openProject(dir), { now: NOW, cwd: dir });
}

/** Run the real command line on the sample app, from the top folder of this repository. */
async function scanCli(t, extra = []) {
  const out = path.join(await tempDir(t), 'report');
  const io = fakeIo({ cwd: REPO, now: () => NOW });
  const code = await main(['scan', 'examples/sample-app', '--out', out, ...extra], io);
  return { code, io, out };
}

/** What the summary looks like on a terminal of a given width. */
function terminal(result, { columns, report = { dir: './base44-exit-report' } } = {}) {
  const stdout = sink({ columns });
  const stderr = sink();
  renderTerminal(result, createUi({ stdout, stderr }), { report });
  return { text: stdout.text(), warnings: stderr.text() };
}

/** What a reader sees of a page: its text, without the styles and the tags. Names and links sit inside their line. */
function shown(html) {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/?(?:code|a)\b[^>]*>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
}

/** One section of the page, by its id, as markup. */
function section(html, id) {
  const from = html.indexOf(`<section id="${id}">`);
  assert.notEqual(from, -1, `the page has no section "${id}"`);
  return html.slice(from, html.indexOf('</section>', from));
}

const times = (text, piece) => text.split(piece).length - 1;

/** Rows of a Markdown table that do not have as many cells as the row above them. */
function unevenRows(markdown) {
  const uneven = [];
  let cells = null;
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|')) {
      cells = null;
      continue;
    }
    const count = line.replace(/\\\|/g, '').split('|').length;
    if (cells !== null && count !== cells) uneven.push(line);
    cells = count;
  }
  return uneven;
}

// ---------------------------------------------------------------- the command

test('scan writes the six report files and says where they are', async (t) => {
  const { code, io, out } = await scanCli(t);
  assert.equal(code, 0);
  assert.deepEqual(readdirSync(out).sort(), REPORT_FILES);

  const result = await sampleResult();
  assert.deepEqual(JSON.parse(readFileSync(path.join(out, 'scan.json'), 'utf8')), viaJson(result));
  assert.equal(readFileSync(path.join(out, 'report.html'), 'utf8'), renderHtml(result));
  assert.equal(readFileSync(path.join(out, 'report.md'), 'utf8'), renderMarkdown(result));
  const csv = renderCsv(result);
  for (const name of ['entities', 'functions', 'pages']) {
    assert.equal(readFileSync(path.join(out, `${name}.csv`), 'utf8'), csv[name], name);
  }

  assert.ok(io.stdout.text().includes(`${out}/report.html`));
  assert.equal(io.stderr.text(), '');
});

test('--json prints exactly the scan result and nothing else', async (t) => {
  const { code, io, out } = await scanCli(t, ['--json']);
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(io.stdout.text()), viaJson(await sampleResult()));
  assert.equal(io.stderr.text(), '');
  assert.deepEqual(readdirSync(out).sort(), REPORT_FILES);
});

test('--no-report prints the summary and writes no files', async (t) => {
  const { code, io, out } = await scanCli(t, ['--no-report']);
  assert.equal(code, 0);
  assert.equal(existsSync(out), false);
  assert.match(io.stdout.text(), /What still runs on Base44/);
  assert.match(io.stdout.text(), /\nNext\n/);
  assert.doesNotMatch(io.stdout.text(), /\nReport\n|report\.html/);
});

test('scan without a path is a usage error that says what to pass', async (t) => {
  const io = fakeIo({ cwd: await tempDir(t) });
  assert.equal(await main(['scan'], io), 2);
  assert.match(io.stderr.text(), /folder/);
  assert.match(io.stderr.text(), /\.zip/);
  assert.match(io.stderr.text(), /base44-exit scan \.\/my-app/);
  assert.equal(io.stdout.text(), '');
  assert.deepEqual(readdirSync(io.cwd), []);
});

test('scan reads one project at a time', async (t) => {
  const io = fakeIo({ cwd: await tempDir(t) });
  assert.equal(await main(['scan', './one', './two'], io), 2);
  assert.match(io.stderr.text(), /one project/);
  assert.deepEqual(readdirSync(io.cwd), []);
});

test('a relative path and the default report folder are taken from the working folder', async (t) => {
  const cwd = await tempDir(t);
  await cp(SAMPLE, path.join(cwd, 'my app'), { recursive: true });
  const io = fakeIo({ cwd, now: () => NOW });

  assert.equal(await main(['scan', 'my app'], io), 0);
  assert.deepEqual(readdirSync(path.join(cwd, 'base44-exit-report')).sort(), REPORT_FILES);
  assert.ok(io.stdout.text().includes('./base44-exit-report/report.html'));
  assert.ok(io.stdout.text().includes('base44-exit door "./my app"'));
  assert.ok(!io.stdout.text().includes(cwd), 'the summary does not spell out where the working folder is');
});

test('a path that is not there fails and names it', async (t) => {
  const io = fakeIo({ cwd: await tempDir(t) });
  assert.equal(await main(['scan', './nope'], io), 1);
  assert.match(io.stderr.text(), /nope/);
  assert.deepEqual(readdirSync(io.cwd), []);
});

test('a file that could not be read is a warning, and the scan still succeeds', async (t) => {
  const cwd = await tempDir(t);
  await writeTree(cwd, {
    'app/package.json': PACKAGE,
    'app/base44/entities/Order.json': entityFile('Order'),
    'app/base44/entities/Broken.json': '{ "name": "Broken", "properties": { ',
  });
  const io = fakeIo({ cwd, now: () => NOW });

  assert.equal(await main(['scan', 'app', '--no-report'], io), 0);
  assert.match(io.stderr.text(), /base44\/entities\/Broken\.json/);
  assert.match(io.stderr.text(), /not valid JSON/);
  assert.doesNotMatch(io.stdout.text(), /Broken/);
});

test('a report folder that cannot be made is a plain failure that names it', async (t) => {
  const cwd = await tempDir(t);
  await writeTree(cwd, { 'app/package.json': PACKAGE, 'app/base44/entities/Order.json': entityFile('Order'), taken: 'a file, not a folder' });
  const io = fakeIo({ cwd, now: () => NOW });

  assert.equal(await main(['scan', 'app', '--out', 'taken'], io), 1);
  assert.ok(io.stderr.text().includes(`The report could not be written to ${path.join(cwd, 'taken')}`));
  assert.match(io.stderr.text(), /--out/);
  assert.doesNotMatch(io.stderr.text(), /\n\s+at /);
});

test('slashes at the end of --out are dropped', async (t) => {
  const cwd = await tempDir(t);
  await writeTree(cwd, { 'app/package.json': PACKAGE, 'app/base44/entities/Order.json': entityFile('Order') });
  const io = fakeIo({ cwd, now: () => NOW });

  assert.equal(await main(['scan', 'app', '--out', 'out//'], io), 0);
  assert.deepEqual(readdirSync(path.join(cwd, 'out')).sort(), REPORT_FILES);
  assert.match(io.stdout.text(), /^\s+out\/report\.html$/m);
});

test('an empty --out is a usage error, and nothing is written into the working folder', async (t) => {
  const cwd = await tempDir(t);
  await writeTree(cwd, { 'app/package.json': PACKAGE, 'app/base44/entities/Order.json': entityFile('Order') });
  const io = fakeIo({ cwd, now: () => NOW });

  assert.equal(await main(['scan', 'app', '--out', ''], io), 2);
  assert.match(io.stderr.text(), /--out/);
  assert.deepEqual(readdirSync(cwd), ['app']);
});

// ---------------------------------------------------------------- the terminal summary

test('control characters in a name do not reach the terminal', async () => {
  const result = structuredClone(await sampleResult());
  result.project.name = 'Shop\u001b[2J\u001b]0;gone\u0007';
  result.entities[1].name = 'Bi\u001b[31mke';
  result.watch[0].items[0] = 'Bi\u001b[31mke';
  result.dependencies[0].detail = 'nine\u009b2J entities\r\nand more';
  result.next[1].command = 'base44-exit door ./a\u001b[1Ab';
  result.problems.push({ file: 'base44/entities/Odd\u001b[5m.json', message: 'This file is not valid JSON\u0007.' });

  const { text, warnings } = terminal(result);
  assert.doesNotMatch(text + warnings, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  assert.match(text, /Shop/);
  assert.match(warnings, /Odd/);
});

test('the terminal summary shows the counts, each service once, the watch list and the next commands', async (t) => {
  const { io, out } = await scanCli(t);
  const text = io.stdout.text();
  const result = await sampleResult();

  // the summary
  assert.match(text, /Pedal & Co\./);
  for (const [label, count] of [
    ['Entities', 9],
    ['Backend functions', 6],
    ['Automations', 3],
    ['Agents', 1],
    ['Pages', 8],
    ['Components', 5],
  ]) {
    assert.match(part(text, 'Pedal & Co.', 'What still runs'), new RegExp(`^\\s+${label}\\s+${count}\\b`, 'm'), label);
  }
  for (const fact of ['42 fields', '208 lines', '420 lines', '102 lines', '^0.8.6', 'entity files']) {
    assert.ok(part(text, 'Pedal & Co.', 'What still runs').includes(fact), fact);
  }

  // one row per service in use
  const services = part(text, 'What still runs on Base44', 'What to watch');
  assert.equal(result.dependencies.length, 11);
  for (const dependency of result.dependencies) {
    const labelled = services.split('\n').filter((line) => line.trimStart().startsWith(dependency.label));
    assert.equal(labelled.length, 1, dependency.label);
    assert.ok(flat(services).includes(dependency.detail), dependency.detail);
    assert.ok(flat(services).includes(dependency.replacement), dependency.replacement);
  }

  // the watch list: warnings first, each with the names it is about
  const watch = part(text, 'What to watch', '\nReport\n');
  assert.equal(result.watch.length, 7);
  for (const item of result.watch) {
    assert.ok(flat(watch).includes(item.message), item.code);
    for (const name of item.items) assert.ok(watch.includes(name), `${item.code}: ${name}`);
  }
  assert.equal(watch.split('\n').filter((line) => /^\s*! /.test(line)).length, 4);
  assert.equal(watch.split('\n').filter((line) => /^\s*· /.test(line)).length, 3);

  // where the report is, and what to run next
  assert.ok(part(text, '\nReport\n', '\nNext\n').includes(`${out}/report.html`));
  const next = part(text, '\nNext\n');
  assert.deepEqual(
    result.next.map((step) => step.command),
    ['base44-exit init', 'base44-exit door ./examples/sample-app', 'base44-exit pull'],
  );
  result.next.forEach((step, index) => {
    assert.ok(next.split('\n').some((line) => line.trim() === `${index + 1}. ${step.command}`), step.command);
    assert.ok(flat(next).includes(step.why), step.why);
  });

  // the same output on any day and in any checkout
  const elsewhere = text.replaceAll(out, '<out>');
  assert.ok(!elsewhere.includes(REPO));
  assert.doesNotMatch(elsewhere, /2026/);
});

test('lines are wrapped to the width of the terminal', async () => {
  const result = await sampleResult();
  for (const columns of [80, 100, 200]) {
    const { text } = terminal(result, { columns });
    const limit = Math.min(columns, 120);
    assert.deepEqual(text.split('\n').filter((line) => line.length > limit), [], `at ${columns} columns`);
    for (const item of result.watch) assert.ok(flat(text).includes(item.message), `${item.code} at ${columns} columns`);
    for (const dependency of result.dependencies) {
      assert.ok(flat(text).includes(dependency.replacement), `${dependency.service} at ${columns} columns`);
    }
  }

  // a width nobody told us about is taken to be 100
  const piped = terminal(result).text.split('\n');
  assert.ok(piped.every((line) => line.length <= 100));
  assert.ok(piped.some((line) => line.length > 80));
});

test('a long list of names is cut short in the terminal and complete in the reports', async (t) => {
  const files = { 'package.json': PACKAGE };
  const names = Array.from({ length: 30 }, (_, i) => `Thing${String(i + 1).padStart(2, '0')}`);
  for (const name of names) files[`base44/entities/${name}.json`] = entityFile(name);
  const result = await scanTree(t, files);

  const { text } = terminal(result);
  assert.ok(flat(text).includes(`${names.slice(0, 8).join(', ')} and 22 more`));
  assert.ok(!text.includes('Thing09'));

  const html = shown(renderHtml(result));
  const markdown = renderMarkdown(result);
  for (const name of names) {
    assert.ok(html.includes(name), `html: ${name}`);
    assert.ok(markdown.includes(name), `markdown: ${name}`);
  }
});

// ---------------------------------------------------------------- report.html

test('report.html is one self-contained page for light, dark and print', async () => {
  const html = renderHtml(await sampleResult());

  assert.match(html, /^<!doctype html>\n<html lang="en">/i);
  assert.match(html, /<meta charset="utf-8">/i);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1">/);
  assert.match(html, /<title>[^<]*Pedal &amp; Co\.[^<]*<\/title>/);

  // nothing is loaded: no scripts, no linked styles, no pictures, no fonts
  assert.doesNotMatch(html, /<script/i);
  assert.doesNotMatch(html, /<link\b/i);
  assert.doesNotMatch(html, /<(img|iframe|object|embed|video|audio|source|picture|base|form)\b/i);
  assert.doesNotMatch(html, /@import|@font-face|url\(/i);
  assert.doesNotMatch(html, /\son\w+\s*=/i);

  assert.match(html, /<meta name="color-scheme" content="light dark">/);
  assert.match(html, /@media \(prefers-color-scheme: dark\)/);
  assert.match(html, /@media print/);

  // a table that scrolls sideways can be reached from the keyboard, and its headers say what they head
  assert.ok(html.includes('<div class="scroll" role="region" aria-label="Entities" tabindex="0">'));
  assert.ok(html.includes('<th scope="col" class="num">Fields</th>'));
  assert.ok(html.includes('<th scope="row"><code>Bike</code></th><td class="num">7</td>'));

  // every address in the page is a jump inside it or a link to this project's documentation
  const addresses = [...html.matchAll(/\b(?:href|src|srcset|action|poster|data)\s*=\s*"([^"]*)"/gi)].map((m) => m[1]);
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  assert.ok(addresses.some((address) => address.startsWith('#')));
  assert.ok(addresses.some((address) => address.startsWith('https://')));
  for (const address of addresses) {
    if (address.startsWith('#')) assert.ok(ids.has(address.slice(1)), `${address} leads nowhere`);
    else assert.match(address, /^https:\/\/github\.com\/FilippoT19\/base44-exit(\/blob\/main\/docs\/[\w./-]+(#[\w-]+)?)?$/, address);
  }
  assert.ok(
    shown(html).includes(
      'Made by base44-exit 0.1.0, an open-source tool that is not affiliated with Base44. ' +
        'The counts come from the exported code, so check anything that matters against your Base44 dashboard.',
    ),
  );
});

test('the HTML report shows the summary, every section and every name', async () => {
  const result = await sampleResult();
  const html = renderHtml(result);
  const text = shown(html);

  assert.match(html, /<h1[^>]*>[^<]*Pedal &amp; Co\./);
  assert.ok(text.includes('1 December 2026'));
  assert.ok(text.includes('base44-exit 0.1.0'));
  assert.ok(text.includes(' 9 Entities 42 fields 6 Backend functions 208 lines 3 Automations 1 Agent 8 Pages 420 lines 5 Components 102 lines '));
  assert.ok(text.includes('The entity list was read from the entity files. The app uses version ^0.8.6 of the Base44 SDK.'));

  for (const title of [
    'What still runs on Base44',
    'What to watch',
    'Next steps',
    'Entities',
    'Backend functions',
    'Automations',
    'Agents',
    'Pages',
    'Secrets to re-create',
    'Base44 addresses in the code',
  ]) {
    assert.match(html, new RegExp(`<h2[^>]*>${title}`), title);
  }
  assert.doesNotMatch(html, /<h2[^>]*>Files that could not be read/);

  for (const dependency of result.dependencies) {
    for (const value of [dependency.label, dependency.detail, dependency.replacement]) assert.ok(text.includes(value), value);
    assert.ok(html.includes(`href="https://github.com/FilippoT19/base44-exit/blob/main/${dependency.doc}"`), dependency.doc);
  }

  // the watch list: what to check first is marked with more than a colour, and each item names what it is about
  const watch = section(html, 'watch');
  assert.equal(times(watch, '<li class="warn">'), 4);
  assert.equal(times(watch, '<li class="info">'), 3);
  assert.equal(times(shown(watch), ' ! Check first '), 4);
  assert.equal(times(shown(watch), ' i Good to know '), 3);
  for (const item of result.watch) {
    assert.ok(shown(watch).includes(`${item.message} ${item.items.join(' ')} `), item.code);
  }

  const steps = shown(section(html, 'next'));
  for (const step of result.next) assert.ok(steps.includes(`${step.command} ${step.why} `), step.command);

  // whole rows of the tables, as they read
  const entities = shown(section(html, 'entities'));
  assert.ok(
    entities.includes(
      '1 JSON file in the entities folder does not describe an entity and was left out. ' +
        'On Base44 an entity with no access rules is open: every user of the app can read and change every record in it.',
    ),
  );
  for (const row of [
    ' AppSetting 3 rules; field rules on api_token a rule decides 1 frontend file ',
    ' Bike 7 none every user of the app 4 frontend files, 3 functions, 1 agent ',
    ' Coupon 3 none every user of the app nothing in the code ',
    ' Review 4 none every user of the app 1 frontend file, 1 function, 1 automation ',
    " User 2 built-in Base44's own rules 1 frontend file ",
  ]) {
    assert.ok(entities.includes(row), row);
  }
  const functions = shown(section(html, 'functions'));
  for (const row of [
    ' importBikes 43 no Bike Location ExtractDataFromUploadedFile src/pages/AdminBikes.jsx ',
    ' monthlyReport 40 yes Bike MaintenanceLog Rental SLACK_WEBHOOK_URL hooks.slack.com the function sendReminder the automation monthly-report ',
    ' sendReminder 25 yes Customer Rental SendEmail the function monthlyReport, the automation daily-reminder ',
    ' stripeWebhook 27 yes Rental STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET npm:stripe@14.21.0 nothing in the code: may be a webhook or scheduled job ',
  ]) {
    assert.ok(functions.includes(row), row);
  }
  assert.ok(shown(section(html, 'automations')).includes(' on-review-created when a Review record is created onReviewCreated '));
  assert.ok(shown(section(html, 'agents')).includes(' support Bike Location '));
  assert.ok(shown(section(html, 'secrets')).includes(' STRIPE_SECRET_KEY createCheckout stripeWebhook '));
  assert.ok(shown(section(html, 'secrets')).includes('The values cannot be exported. Copy each one by hand'));
  assert.ok(shown(section(html, 'addresses')).includes(' pedal-and-co.base44.app 1 '));

  // the pages, the components, and what they call on the SDK
  const pages = shown(section(html, 'pages'));
  assert.ok(pages.includes(' AdminOverview 54 yes AppSetting Customer MaintenanceLog Rental User '));
  assert.ok(pages.includes('The app also has 5 components (102 lines). 2 of them call the Base44 SDK: PhotoUpload, SupportChat.'));
  for (const calls of [
    ' Entity methods create delete filter get list subscribe update ',
    ' Sign-in and user calls loginViaEmailPassword loginWithProvider logout me redirectToLogin resetPasswordRequest updateMe ',
    ' Backend functions called createCheckout importBikes ',
    ' Built-in integrations UploadFile UploadPrivateFile ',
    ' Live updates on Rental ',
    ' Agent calls addMessage createConversation subscribeToConversation ',
  ]) {
    assert.ok(pages.includes(calls), calls);
  }
  assert.ok(!pages.includes('Connectors'), 'a kind of call the app never makes is left out');

  const named = [
    ...result.entities,
    ...result.functions,
    ...result.automations,
    ...result.agents,
    ...result.frontend.pages,
    ...result.secrets,
  ].map((item) => item.name);
  assert.equal(named.length, 9 + 6 + 3 + 1 + 8 + 3);
  for (const name of named) assert.ok(text.includes(name), name);
  for (const { host } of result.base44_addresses) assert.ok(text.includes(host), host);
  for (const value of ['api.stripe.com', 'hooks.slack.com', 'npm:stripe@14.21.0', '0 8 * * *', 'api_token', 'may be a webhook or scheduled job']) {
    assert.ok(text.includes(value), value);
  }

  // the sample's tables are short, so nothing is folded
  assert.doesNotMatch(html, /<details/);
});

test('names read from the code cannot put markup into a report', async (t) => {
  const evil = '<img src=x onerror=alert(1)>';
  const result = await scanTree(t, {
    'package.json': PACKAGE,
    'base44/config.jsonc': JSON.stringify({ name: `Shop ${evil} & "Sons"` }),
    'base44/entities/Order.json': entityFile(`Order${evil}`),
    'base44/workflows/nightly.jsonc': JSON.stringify({
      name: '"><script>alert(2)</script>',
      trigger_type: 'scheduled',
      cron_expression: '0 3 * * *',
      function_name: 'tidy',
    }),
  });
  assert.equal(result.project.name, `Shop ${evil} & "Sons"`);
  assert.ok(result.entities.some((entity) => entity.name === `Order${evil}`));
  assert.equal(result.automations[0].name, '"><script>alert(2)</script>');

  const html = renderHtml(result);
  assert.doesNotMatch(html, /<img|<script|<\/script/i);
  assert.ok(html.includes('Shop &lt;img src=x onerror=alert(1)&gt; &amp; &quot;Sons&quot;'));
  assert.ok(html.includes('Order&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&quot;&gt;&lt;script&gt;alert(2)&lt;/script&gt;'));

  // in Markdown, names sit in code spans and other text has its angle brackets escaped
  const markdown = renderMarkdown(result);
  assert.ok(markdown.includes('# Shop \\<img src=x onerror=alert(1)\\> & "Sons"'));
  assert.ok(markdown.includes('`Order<img src=x onerror=alert(1)>`'));
  assert.doesNotMatch(markdown.replace(/`[^`\n]*`/g, ''), /(?<!\\)<(img|script)/i);
});

test('a long table can be folded away, and stays open until the reader folds it', async (t) => {
  const files = { 'package.json': PACKAGE };
  for (let i = 1; i <= 40; i++) files[`base44/entities/Thing${i}.json`] = entityFile(`Thing${i}`);
  const html = renderHtml(await scanTree(t, files));

  // 40 entity files and the built-in User
  assert.match(html, /<details open>\s*<summary>[^<]*41 entities/);
  assert.doesNotMatch(html, /<details(?! open>)/);
});

test('an app with only a frontend renders without gaps or empty sections', async (t) => {
  const result = await scanTree(t, {
    'package.json': PACKAGE,
    'src/api/base44Client.js': lines("import { createClient } from '@base44/sdk';", "export const base44 = createClient({ appId: 'abc' });"),
    'src/pages/Home.jsx': lines(
      "import { base44 } from '@/api/base44Client';",
      'export default function Home() {',
      '  base44.entities.Task.list();',
      '  return <main />;',
      '}',
    ),
  });
  assert.equal(result.summary.entity_source, 'code');

  const html = renderHtml(result);
  const csv = renderCsv(result);
  const outputs = { html: shown(html), markdown: renderMarkdown(result), terminal: terminal(result).text, ...csv };
  for (const [name, text] of Object.entries(outputs)) {
    assert.doesNotMatch(text, /\b(undefined|null|NaN)\b|\[object Object\]/, name);
  }

  for (const title of ['Backend functions', 'Automations', 'Agents', 'Secrets to re-create', 'Base44 addresses in the code']) {
    assert.doesNotMatch(html, new RegExp(`<h2[^>]*>${title}`), title);
    assert.doesNotMatch(outputs.markdown, new RegExp(`^## ${title}$`, 'm'), title);
  }
  for (const title of ['What still runs on Base44', 'What to watch', 'Next steps', 'Entities', 'Pages']) {
    assert.match(html, new RegExp(`<h2[^>]*>${title}`), title);
    assert.match(outputs.markdown, new RegExp(`^## ${title}$`, 'm'), title);
  }
  for (const text of [outputs.html, outputs.markdown, outputs.terminal]) {
    assert.match(text, /inferred from the code/);
    assert.doesNotMatch(text, /\b0 (fields|lines)\b|The app also has/);
  }
  assert.doesNotMatch(html, /<p>\s*<\/p>|<ul[^>]*>\s*<\/ul>|<tbody>\s*<\/tbody>/);

  // what the entity files would have said is unknown, and is called that
  assert.ok(outputs.html.includes(' Task unknown unknown unknown 1 frontend file '));
  assert.ok(outputs.markdown.includes('| `Task` | unknown | unknown | unknown | 1 frontend file |'));
  assert.deepEqual(rows(csv.entities).slice(1), ['Task,,unknown,unknown,1,0,yes', 'User,,built-in,built-in,0,0,no']);
  assert.deepEqual(rows(csv.functions), ['function,lines,service_role,entities,secrets,outside_hosts,called_by,note']);
  assert.deepEqual(rows(csv.pages).slice(1), ['Home,5,no,Task']);
});

test('files that could not be read are listed in the page and in the Markdown report', async (t) => {
  const result = await scanTree(t, {
    'package.json': PACKAGE,
    'base44/entities/Order.json': entityFile('Order'),
    'base44/entities/Broken.json': '{ "name": "Broken", "properties": { ',
  });
  assert.deepEqual(result.problems.map((problem) => problem.file), ['base44/entities/Broken.json']);
  const [{ message }] = result.problems;

  const html = renderHtml(result);
  assert.ok(html.includes('<a href="#problems">Files that could not be read</a>'));
  const listed = shown(section(html, 'problems'));
  assert.ok(listed.includes('Files that could not be read'));
  assert.ok(listed.includes(` base44/entities/Broken.json ${message} `));

  const markdown = renderMarkdown(result);
  assert.match(markdown, /^## Files that could not be read$/m);
  assert.ok(flat(markdown.replace(/\\/g, '')).includes(`| \`base44/entities/Broken.json\` | ${message} |`));
});

test('an automation says in plain words when it runs', async () => {
  const result = structuredClone(await sampleResult());
  const [daily, monthly, review] = result.automations;
  daily.schedule = null;
  monthly.function = null;
  review.events = ['create', 'update', 'delete'];
  result.automations.push(
    { ...review, name: 'two-events', events: ['update', 'delete'] },
    { ...review, name: 'any-change', events: [] },
    { ...review, name: 'no-entity', entity: null, events: [] },
  );

  const markdown = renderMarkdown(result);
  const page = shown(section(renderHtml(result), 'automations'));
  for (const [name, runs, fn] of [
    ['daily-reminder', 'on a schedule', 'sendReminder'],
    ['monthly-report', 'on a schedule: 0 6 1 * *', null],
    ['on-review-created', 'when a Review record is created, updated or deleted', 'onReviewCreated'],
    ['two-events', 'when a Review record is updated or deleted', 'onReviewCreated'],
    ['any-change', 'when a Review record changes', 'onReviewCreated'],
    ['no-entity', 'on a data change', 'onReviewCreated'],
  ]) {
    assert.ok(page.includes(` ${name} ${runs} ${fn ?? 'not set'} `), `page: ${name}`);
    assert.ok(markdown.replace(/`/g, '').includes(`| ${name} | ${runs} | ${fn ?? 'not set'} |`), `markdown: ${name}`);
  }
});

test('the notes around the tables follow what was found', async () => {
  const result = structuredClone(await sampleResult());
  const outputs = () => [shown(renderHtml(result)), renderMarkdown(result).replace(/`/g, '')];

  // two files that are not entities, and no entity left open
  result.summary.data_files = 2;
  for (const entity of result.entities) if (entity.access === 'none') entity.access = 'rules';
  for (const text of outputs()) {
    assert.ok(text.includes('2 JSON files in the entities folder do not describe an entity and were left out.'));
    assert.ok(!text.includes('an entity with no access rules is open'));
  }

  // nothing to say above the entity table
  result.summary.data_files = 0;
  for (const text of outputs()) assert.ok(!text.includes('in the entities folder'));
  assert.doesNotMatch(renderHtml(result), /<p>\s*<\/p>/);
  assert.doesNotMatch(renderMarkdown(result), /\n{3,}/);

  // one component, which calls the SDK
  result.frontend.components = { count: 1, lines: 1, using_sdk: [{ name: 'Only', file: 'src/components/Only.jsx', lines: 1 }] };
  for (const text of outputs()) assert.ok(text.includes('The app also has 1 component (1 line). 1 of them calls the Base44 SDK: Only.'));

  // components that never touch the SDK
  result.frontend.components = { count: 3, lines: 30, using_sdk: [] };
  for (const text of outputs()) {
    assert.ok(text.includes('The app also has 3 components (30 lines).'));
    assert.ok(!text.includes('of them'));
  }
});

test('large counts are grouped in thousands for people and left plain for a spreadsheet', async () => {
  const result = structuredClone(await sampleResult());
  result.summary.page_lines = 12345;
  result.functions[0].lines = 12345;

  assert.ok(shown(renderHtml(result)).includes(' 8 Pages 12,345 lines '));
  assert.ok(shown(renderHtml(result)).includes(' createCheckout 12,345 yes '));
  assert.ok(renderMarkdown(result).includes('| Pages | 8 | 12,345 lines |'));
  assert.ok(renderMarkdown(result).includes('| `createCheckout` | 12,345 | yes |'));
  assert.match(terminal(result).text, /^\s+Pages\s+8\s+12,345 lines$/m);
  assert.ok(renderCsv(result).functions.includes('\ncreateCheckout,12345,yes,'));
});

// ---------------------------------------------------------------- report.md

test('report.md carries the same sections as Markdown tables', async () => {
  const result = await sampleResult();
  const markdown = renderMarkdown(result);

  assert.match(markdown, /^# Pedal & Co\.: what still depends on Base44\n/);
  assert.ok(markdown.includes('2026-12-01'));
  assert.ok(markdown.includes('base44-exit 0.1.0'));
  assert.ok(markdown.endsWith('\n'));
  assert.doesNotMatch(markdown, /\n{3,}/);

  const titles = [...markdown.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(titles, [
    'Summary',
    'What still runs on Base44',
    'What to watch',
    'Next steps',
    'Entities',
    'Backend functions',
    'Automations',
    'Agents',
    'Pages',
    'Secrets to re-create',
    'Base44 addresses in the code',
  ]);
  assert.deepEqual(unevenRows(markdown), []);

  for (const dependency of result.dependencies) {
    assert.ok(markdown.includes(`| ${dependency.label} | ${dependency.detail} | ${dependency.replacement} |`), dependency.label);
    assert.ok(markdown.includes(`(https://github.com/FilippoT19/base44-exit/blob/main/${dependency.doc})`), dependency.doc);
  }
  for (const item of result.watch) {
    assert.ok(markdown.includes(item.message), item.code);
    assert.ok(markdown.includes(item.items.map((name) => `\`${name}\``).join(', ')), item.code);
  }
  assert.equal(times(markdown, '\n- **Check first.** '), 4);
  assert.equal(times(markdown, '\n- **Good to know.** '), 3);
  result.next.forEach((step, index) => assert.ok(markdown.includes(`\n${index + 1}. \`${step.command}\` ${step.why}.\n`), step.command));

  // the summary, with the counts on the right
  assert.ok(
    markdown.includes(
      lines(
        '| Part of the app | How many | Size |',
        '| --- | ---: | --- |',
        '| Entities | 9 | 42 fields |',
        '| Backend functions | 6 | 208 lines |',
        '| Automations | 3 |  |',
        '| Agents | 1 |  |',
        '| Pages | 8 | 420 lines |',
        '| Components | 5 | 102 lines |',
      ),
    ),
  );
  assert.ok(markdown.includes('The entity list was read from the entity files. The app uses version `^0.8.6` of the Base44 SDK.'));
  assert.ok(markdown.includes('| Entity | Fields | Access rules | Who can read | Used by |\n| --- | ---: | --- | --- | --- |\n'));
  assert.ok(
    markdown.includes(
      '\n\n1 JSON file in the entities folder does not describe an entity and was left out. ' +
        'On Base44 an entity with no access rules is open: every user of the app can read and change every record in it.\n\n',
    ),
  );
  for (const row of [
    '| `AppSetting` | 3 | rules; field rules on `api_token` | a rule decides | 1 frontend file |',
    '| `Bike` | 7 | none | every user of the app | 4 frontend files, 3 functions, 1 agent |',
    '| `Coupon` | 3 | none | every user of the app | nothing in the code |',
    '| `Review` | 4 | none | every user of the app | 1 frontend file, 1 function, 1 automation |',
    "| `User` | 2 | built-in | Base44's own rules | 1 frontend file |",
    '| `importBikes` | 43 | no | `Bike`, `Location` |  |  | `ExtractDataFromUploadedFile` | `src/pages/AdminBikes.jsx` |',
    '| `monthlyReport` | 40 | yes | `Bike`, `MaintenanceLog`, `Rental` | `SLACK_WEBHOOK_URL` | `hooks.slack.com` | the function `sendReminder` | the automation `monthly-report` |',
    '| `sendReminder` | 25 | yes | `Customer`, `Rental` |  |  | `SendEmail` | the function `monthlyReport`, the automation `daily-reminder` |',
    '| `stripeWebhook` | 27 | yes | `Rental` | `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | `npm:stripe@14.21.0` |  | nothing in the code: may be a webhook or scheduled job |',
    '| `support` | `Bike`, `Location` |',
    '| `AdminOverview` | 54 | yes | `AppSetting`, `Customer`, `MaintenanceLog`, `Rental`, `User` |',
  ]) {
    assert.ok(markdown.includes(`\n${row}\n`), row);
  }
  assert.ok(markdown.includes('\n\nThe app also has 5 components (102 lines). 2 of them call the Base44 SDK: `PhotoUpload`, `SupportChat`.\n\n'));
  assert.ok(
    markdown.includes(
      lines(
        'What the pages and components call on the Base44 SDK:',
        '',
        '- Entity methods: `create`, `delete`, `filter`, `get`, `list`, `subscribe`, `update`',
        '- Sign-in and user calls: `loginViaEmailPassword`, `loginWithProvider`, `logout`, `me`, `redirectToLogin`, `resetPasswordRequest`, `updateMe`',
        '- Backend functions called: `createCheckout`, `importBikes`',
        '- Built-in integrations: `UploadFile`, `UploadPrivateFile`',
        '- Live updates on: `Rental`',
        '- Agent calls: `addMessage`, `createConversation`, `subscribeToConversation`',
        '',
        '## Secrets to re-create',
      ),
    ),
  );
  assert.ok(markdown.includes('The values cannot be exported. Copy each one by hand'));
  assert.ok(markdown.trimEnd().endsWith('check anything that matters against your Base44 dashboard.'));
  assert.match(markdown, /\n---\n\nMade by \[base44-exit\]\(https:\/\/github\.com\/FilippoT19\/base44-exit\) 0\.1\.0, an open-source tool that is not affiliated with Base44\./);

  const tableRows = markdown.split('\n').filter((line) => line.startsWith('| `'));
  const startingWith = (name) => tableRows.filter((line) => line.startsWith(`| \`${name}\` |`));
  for (const entity of result.entities) assert.equal(startingWith(entity.name).length, 1, entity.name);
  for (const fn of result.functions) assert.equal(startingWith(fn.name).length, 1, fn.name);
  for (const page of result.frontend.pages) assert.equal(startingWith(page.name).length, 1, page.name);
  assert.ok(markdown.includes('| `Rental` | 9 | rules |'));
  assert.ok(markdown.includes('| `createCheckout` | 49 | yes | `Bike`, `Rental` | `STRIPE_SECRET_KEY` | `api.stripe.com` |'));
  assert.ok(markdown.includes('| `daily-reminder` | on a schedule: `0 8 * * *` | `sendReminder` |'));
  assert.ok(markdown.includes('| `on-review-created` | when a `Review` record is created | `onReviewCreated` |'));
  assert.ok(markdown.includes('| `AdminOverview` | 54 | yes |'));
  assert.ok(markdown.includes('| `STRIPE_SECRET_KEY` | `createCheckout`, `stripeWebhook` |'));
  assert.ok(markdown.includes('| `pedal-and-co.base44.app` | 1 |'));
});

test('a pipe, a backtick or a line break in a name does not break a Markdown table', async () => {
  const result = structuredClone(await sampleResult());
  result.project.name = 'Pedal\n& Co.';
  result.entities[0].name = 'App|Setting';
  result.frontend.pages[0].name = 'Admin`Bikes';
  result.frontend.pages[1].name = '`start';
  result.functions[0].name = 'two\r\nlines';
  result.dependencies[0].detail = 'a | b * c';
  const markdown = renderMarkdown(result);

  assert.match(markdown, /^# Pedal & Co\.: what still depends on Base44\n/);
  assert.deepEqual(unevenRows(markdown), []);
  assert.ok(markdown.includes('| `App\\|Setting` | 3 |'));
  assert.ok(markdown.includes('| ``Admin`Bikes`` | 86 |'));
  assert.ok(markdown.includes('| `` `start `` | 54 |'));
  assert.ok(markdown.includes('\n| `two lines` | 49 |'));
  assert.ok(markdown.includes('| a \\| b \\* c |'));
});

// ---------------------------------------------------------------- the CSV files

test('the three CSV files have the agreed columns and one row per item', async () => {
  const csv = renderCsv(await sampleResult());
  assert.deepEqual(Object.keys(csv), ['entities', 'functions', 'pages']);
  for (const text of Object.values(csv)) assert.match(text, /[^\n]\n$/);

  assert.deepEqual(rows(csv.entities), [
    'entity,fields,access,read_rule,used_in_frontend,used_in_functions,referenced',
    'AppSetting,3,rules,rule,1,0,yes',
    'Bike,7,none,open,4,3,yes',
    'Coupon,3,none,open,0,0,no',
    'Customer,4,rules,rule,1,1,yes',
    'Location,4,rules,open,2,1,yes',
    'MaintenanceLog,6,rules,rule,2,1,yes',
    'Rental,9,rules,rule,4,4,yes',
    'Review,4,none,open,1,1,yes',
    'User,2,built-in,built-in,1,0,yes',
  ]);
  assert.deepEqual(rows(csv.functions), [
    'function,lines,service_role,entities,secrets,outside_hosts,called_by,note',
    'createCheckout,49,yes,Bike Rental,STRIPE_SECRET_KEY,api.stripe.com,src/pages/Checkout.jsx,',
    'importBikes,43,no,Bike Location,,,src/pages/AdminBikes.jsx,',
    'monthlyReport,40,yes,Bike MaintenanceLog Rental,SLACK_WEBHOOK_URL,hooks.slack.com,automation:monthly-report,',
    'onReviewCreated,24,no,Review,,,automation:on-review-created,',
    'sendReminder,25,yes,Customer Rental,,,function:monthlyReport automation:daily-reminder,',
    'stripeWebhook,27,yes,Rental,STRIPE_SECRET_KEY STRIPE_WEBHOOK_SECRET,,,may be a webhook or scheduled job',
  ]);
  assert.deepEqual(rows(csv.pages), [
    'page,lines,admin,entities',
    'AdminBikes,86,yes,Bike MaintenanceLog',
    'AdminOverview,54,yes,AppSetting Customer MaintenanceLog Rental User',
    'BikeDetail,74,no,Bike Rental Review',
    'Bikes,39,no,Bike Location',
    'Checkout,36,no,Rental',
    'Home,39,no,Bike Location',
    'Login,38,no,',
    'MyRentals,54,no,Rental',
  ]);
});

test('CSV cells are quoted when they must be, and cannot run as formulas in a spreadsheet', async () => {
  const result = structuredClone(await sampleResult());
  result.functions[0].name = '=HYPERLINK("http://example.org","open")';
  result.functions[0].note = 'first, second';
  result.functions[1].note = ' padded ';
  result.frontend.pages[0].name = '@SUM(A1)';
  result.frontend.pages[1].name = 'two\nlines';
  result.entities[0].name = '+1';
  result.entities[1].name = '-1';
  result.entities[2].name = '\tTabbed';
  const csv = renderCsv(result);

  assert.ok(
    csv.functions.includes(
      '\n"\'=HYPERLINK(""http://example.org"",""open"")",49,yes,Bike Rental,STRIPE_SECRET_KEY,api.stripe.com,src/pages/Checkout.jsx,"first, second"\n',
    ),
  );
  assert.ok(csv.functions.includes(',src/pages/AdminBikes.jsx," padded "\n'), 'a space at the edge of a cell is kept by quoting the cell');
  assert.ok(csv.pages.includes("\n'@SUM(A1),86,yes,"));
  assert.ok(csv.pages.includes('\n"two\nlines",54,yes,'));
  assert.ok(csv.entities.includes("\n'+1,3,rules,"));
  assert.ok(csv.entities.includes("\n'-1,7,none,"));
  assert.ok(csv.entities.includes("\n'\tTabbed,3,none,"));
});

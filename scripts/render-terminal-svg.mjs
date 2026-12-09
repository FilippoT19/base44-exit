#!/usr/bin/env node
// Draws the two pictures of the README from what the tool really prints, so they cannot show
// something the tool does not do.
//
//   node scripts/render-terminal-svg.mjs           write docs/assets/scan.svg and verify.svg
//   node scripts/render-terminal-svg.mjs --check   say whether they are out of date (exit 1 if so)
//
// scan.svg:   `base44-exit scan ./my-app` on a copy of the sample app.
// verify.svg: `base44-exit verify` after the sample was copied out of the stand-in for Base44 and
//             loaded into a local Postgres behind the stand-in for Supabase's API.
import { cp, mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ESC = '\u001b';
const SGR = new RegExp(`${ESC}\\[([0-9;]*)m`, 'g');
const OTHER_CODES = new RegExp(`${ESC}\\[[0-9;]*[A-Za-z]`, 'g');

// What each colour code of src/core/ui.mjs switches on, and which code switches it off again.
const ON = { 1: 'bold', 2: 'dim', 31: 'red', 32: 'green', 33: 'yellow', 36: 'cyan' };
const OFF = { 22: ['bold', 'dim'], 39: ['red', 'green', 'yellow', 'cyan'], 0: ['bold', 'dim', 'red', 'green', 'yellow', 'cyan'] };
const ORDER = ['bold', 'dim', 'red', 'green', 'yellow', 'cyan'];

const FONT_SIZE = 13;
const CHAR = 8; // the room given to one character; every line is set to exactly its length times this
const LINE = 19;
const PAD = 18;
const BAR = 34;

const STYLE = `
  .window { fill: #1f2430; }
  .bar { fill: #2a3042; }
  text { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace; font-size: ${FONT_SIZE}px; fill: #d5d9e2; white-space: pre; }
  .title { fill: #8f97aa; }
  .bold { font-weight: 600; fill: #ffffff; }
  .dim { fill: #8a92a6; }
  .red { fill: #f28b8b; }
  .green { fill: #8fd4a0; }
  .yellow { fill: #e8c574; }
  .cyan { fill: #7ecbe3; }`;

const escapeXml = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * A picture of a terminal that shows `text`, with its colour codes turned into colours.
 *
 * @param {string} text what a command printed, colour codes included
 * @param {{title: string}} options the title is shown in the bar and read out by screen readers
 * @returns {string} an SVG document
 */
export function ansiToSvg(text, { title }) {
  const active = new Set();
  const rows = [];
  let longest = 0;
  for (const written of text.replace(/\n+$/, '').split('\n')) {
    // A carriage return takes the cursor back to the start of the line, and the tool then wipes
    // the line before writing on: only what follows the last one is left standing.
    const raw = written.slice(written.lastIndexOf('\r') + 1);
    let row = '';
    let length = 0;
    let at = 0;
    const put = (piece) => {
      const plain = piece.replace(OTHER_CODES, '');
      if (plain === '') return;
      length += [...plain].length;
      const classes = ORDER.filter((name) => active.has(name));
      row += classes.length > 0 ? `<tspan class="${classes.join(' ')}">${escapeXml(plain)}</tspan>` : escapeXml(plain);
    };
    for (const code of raw.matchAll(SGR)) {
      put(raw.slice(at, code.index));
      at = code.index + code[0].length;
      for (const number of code[1] === '' ? [0] : code[1].split(';').map(Number)) {
        if (ON[number]) active.add(ON[number]);
        for (const name of OFF[number] ?? []) active.delete(name);
      }
    }
    put(raw.slice(at));
    rows.push({ row, length });
    longest = Math.max(longest, length);
  }

  const width = Math.ceil(longest * CHAR + PAD * 2);
  const height = BAR + PAD + rows.length * LINE + PAD - 6;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Terminal: ${escapeXml(title).replaceAll('"', '&quot;')}">`,
    `<style>${STYLE}\n</style>`,
    `<rect class="window" width="${width}" height="${height}" rx="10"/>`,
    `<path class="bar" d="M0 10a10 10 0 0 1 10-10h${width - 20}a10 10 0 0 1 10 10v${BAR - 10}H0z"/>`,
    `<text class="title" x="${PAD}" y="22">${escapeXml(title)}</text>`,
  ];
  rows.forEach(({ row, length }, index) => {
    if (row === '') return;
    out.push(`<text x="${PAD}" y="${BAR + PAD + index * LINE + 6}" textLength="${length * CHAR}" lengthAdjust="spacing" xml:space="preserve">${row}</text>`);
  });
  out.push('</svg>', '');
  return out.join('\n');
}

const plain = (line) => line.replace(OTHER_CODES, '');
/** The command as typed, an empty line, and what it printed. */
const shown = (command, printed) => `${ESC}[2m$${ESC}[22m ${ESC}[1m${command}${ESC}[22m\n\n${printed.replace(/^\n+/, '')}`;

/** A terminal that keeps what is written to it, and says it shows colours. */
function terminal() {
  const chunks = [];
  return { isTTY: true, columns: 100, write: (text) => chunks.push(String(text)) > 0, text: () => chunks.join('') };
}

async function run(main, argv, { cwd, env = {}, now }) {
  const stdout = terminal();
  const stderr = terminal();
  const code = await main(argv, { stdout, stderr, cwd, env: { TERM: 'xterm-256color', ...env }, now: () => now });
  if (code !== 0) throw new Error(`base44-exit ${argv.join(' ')} ended with ${code}:\n${plain(stderr.text())}`);
  return stdout.text();
}

/**
 * The scan prints more than fits a picture. The long middle part (one entry for each service, with
 * what replaces it) and the closing list of next steps are left out, and the picture says so.
 */
function shortenScan(text) {
  const lines = text.replace(/\n+$/, '').split('\n');
  const find = (start) => {
    const index = lines.findIndex((line) => plain(line).startsWith(start));
    if (index === -1) throw new Error(`The scan no longer prints a line that starts with "${start}"; scripts/render-terminal-svg.mjs has to follow.`);
    return index;
  };
  const services = find('What still runs on Base44');
  const watch = find('What to watch');
  const next = find('Next');
  const listed = lines.slice(services + 1, watch).filter((line) => /^ {2}\S/.test(plain(line))).length;
  return [
    ...lines.slice(0, services + 1),
    `${ESC}[2m  (${listed} services follow here, each with what replaces it; left out of this picture)${ESC}[22m`,
    '',
    ...lines.slice(watch, next),
  ].join('\n').replace(/\n+$/, '');
}

/** The pictures, by the path they are kept at. */
export async function renderAll() {
  const { main } = await import('../src/cli/main.mjs');
  const { SAMPLE_APP_DIR } = await import('../examples/mock-base44/server.mjs');
  const { makeSampleExport, DOOR_KEY, SAMPLE_NOW } = await import('../test/support/sample-export.mjs');
  const { applySql, newDb, SQL_ORDER } = await import('../test/support/pg.mjs');
  const { startMockSupabase } = await import('../test/support/mock-supabase.mjs');

  const work = await mkdtemp(path.join(tmpdir(), 'b44x-pictures-'));
  const closing = [() => rm(work, { recursive: true, force: true })];
  try {
    // scan
    await cp(SAMPLE_APP_DIR, path.join(work, 'my-app'), { recursive: true });
    const scanned = await run(main, ['scan', './my-app', '--no-report'], { cwd: work, now: SAMPLE_NOW });

    // verify, with every side there to be counted
    const sample = await makeSampleExport({ now: SAMPLE_NOW });
    closing.push(() => sample.cleanup());
    await cp(sample.dir, path.join(work, 'base44-export'), { recursive: true });
    await run(main, ['schema'], { cwd: work, now: SAMPLE_NOW });
    const db = await newDb();
    closing.push(() => db.close());
    await applySql(db, Object.fromEntries(SQL_ORDER.map((name) => [name, readFileSync(path.join(work, 'base44-export', 'sql', name), 'utf8')])));
    const key = 'a-key-for-the-picture-0123456789';
    const supabase = await startMockSupabase({ db, key });
    closing.push(() => supabase.close());
    const env = { SUPABASE_URL: supabase.url, SUPABASE_SECRET_KEY: key, BASE44_EXIT_DOOR_URL: sample.mock.doorUrl, BASE44_EXIT_DOOR_KEY: DOOR_KEY };
    await run(main, ['push'], { cwd: work, env, now: SAMPLE_NOW });
    const verified = await run(main, ['verify'], { cwd: work, env, now: SAMPLE_NOW });

    return {
      'docs/assets/scan.svg': ansiToSvg(shown('base44-exit scan ./my-app', shortenScan(scanned)), { title: 'base44-exit scan' }),
      'docs/assets/verify.svg': ansiToSvg(shown('base44-exit verify', verified), { title: 'base44-exit verify' }),
    };
  } finally {
    for (const close of closing.reverse()) await close().catch(() => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const pictures = await renderAll();
  const stale = [];
  for (const [rel, svg] of Object.entries(pictures)) {
    const file = path.join(ROOT, rel);
    const current = await readFile(file, 'utf8').catch(() => null);
    if (current === svg) continue;
    stale.push(rel);
    if (!check) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, svg);
    }
  }
  if (check && stale.length > 0) {
    console.error(`Out of date: ${stale.join(', ')}. Run "node scripts/render-terminal-svg.mjs".`);
    process.exit(1);
  }
  console.log(stale.length === 0 ? 'The pictures are up to date.' : `Wrote ${stale.join(' and ')}.`);
  process.exit(0);
}

import { REPOSITORY } from '../../version.mjs';
import {
  HEADLINE,
  LEVELS,
  NO_RECORDS,
  OPEN_ENTITIES,
  READ_WORDS,
  SECRET_VALUES,
  accessRules,
  calledBy,
  componentsSentence,
  dataFilesSentence,
  docUrl,
  frontendCalls,
  levelOf,
  number,
  outsideOf,
  plural,
  readRule,
  runsWhen,
  scanned,
  servicesOf,
  sourceSentence,
  summaryRows,
  usedBy,
  yesNo,
} from './words.mjs';

/** A table longer than this can be folded away. It starts open, so that searching and printing see every row. */
const FOLD_ABOVE = 12;

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (value) => String(value).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

/** Markup that is safe to put in the page as it is. Only `html` below makes one. */
class Markup {
  constructor(text) {
    this.text = text;
  }
}

/**
 * Build markup from a template. Every value put into it is escaped unless it is markup built the
 * same way (or a list of such), so a name read from the code can never become a tag.
 */
function html(strings, ...values) {
  let text = strings[0];
  values.forEach((value, index) => {
    text += toText(value) + strings[index + 1];
  });
  return new Markup(text);
}

function toText(value) {
  if (value instanceof Markup) return value.text;
  if (Array.isArray(value)) return value.map(toText).join('');
  if (value === null || value === undefined || value === false) return '';
  return escape(value);
}

const name = (value) => html`<code>${value}</code>`;
/** A sentence from words.mjs: our words as text, names as code. */
const sentence = (parts) => parts.map((part) => (typeof part === 'string' ? part : name(part.code)));
/** Several names side by side. The space after each lets a long list wrap between names. */
const names = (values) => values.map((value) => html`${name(value)} `);
const num = (title) => ({ title, num: true });

// The look: a moving-out manifest. Black ink on white, headings in the typeface of road and exit
// signs (DIN), and one loud colour, the green of an exit sign, kept for the band of arrows that
// leads from "on Base44 today" to "on your own stack". System fonts only; nothing is loaded.
const STYLE = html`
:root {
  color-scheme: light dark;
  --page: #fff;
  --ink: #000;
  --ink-2: #55605b;
  --rule: #d5dad7;
  --fill: #f3f5f4;
  --exit: #00794a;
  --on-exit: #fff;
  --warn: #fbb315;
  --on-warn: #0b0b0b;
  --sign: Bahnschrift, 'DIN Alternate', 'Franklin Gothic Medium', 'Nimbus Sans Narrow', sans-serif-condensed, sans-serif;
  --text: system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', Arial, sans-serif;
  --mono: ui-monospace, 'Cascadia Code', 'Source Code Pro', Menlo, Consolas, 'DejaVu Sans Mono', monospace;
}
@media (prefers-color-scheme: dark) {
  :root { --page: #121514; --ink: #f2f4f3; --ink-2: #a4ada8; --rule: #2d3431; --fill: #1a1f1d; --exit: #3fcf8e; --on-exit: #0b0b0b; }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; background: var(--page); color: var(--ink); font: 1rem/1.55 var(--text); }
.sheet { max-width: 72rem; margin: 0 auto; padding: 3.5rem 1.5rem 5rem; }
h1, h2, h3, .counts b, .steps li::before { font-family: var(--sign); font-weight: 700; }
h1 { margin: 0; font-size: clamp(2.5rem, 6vw, 4rem); line-height: 1.02; overflow-wrap: anywhere; }
h2 { margin: 4rem 0 1rem; font-size: 1.75rem; line-height: 1.15; }
h3 { margin: 0; font-size: 1.1875rem; line-height: 1.25; }
section > h3 { margin: 2.25rem 0 .75rem; }
p { margin: 0 0 .75rem; max-width: 70ch; }
a { color: var(--exit); text-underline-offset: .16em; }
a:focus-visible, summary:focus-visible, .scroll:focus-visible { outline: 2px solid var(--exit); outline-offset: 3px; }
code { font: .875em/1.4 var(--mono); background: var(--fill); padding: .1em .35em; border-radius: .25rem; overflow-wrap: anywhere; }
.lede { margin: .9rem 0 .5rem; max-width: 52ch; font-size: 1.25rem; line-height: 1.4; }
.fine { color: var(--ink-2); font-size: .875rem; }

.counts { list-style: none; display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 1.25rem 1.5rem; margin: 2.5rem 0 1rem; padding: 1.25rem 0 0; border-top: 2px solid var(--ink); }
.counts b { display: block; font-size: 2.75rem; line-height: 1; }
.counts span { display: block; margin-top: .35rem; font-weight: 600; }
.counts small { display: block; color: var(--ink-2); font-size: .875rem; }

nav ul { list-style: none; display: flex; flex-wrap: wrap; gap: .35rem 1.5rem; margin: 2rem 0 0; padding: 0; font-size: .9375rem; }

.sides, .ledger li { display: grid; grid-template-columns: minmax(0, 5fr) 2.75rem minmax(0, 6fr); }
.sides { padding: 1rem 0 .5rem; border-bottom: 2px solid var(--ink); font-size: .9375rem; font-weight: 600; }
.sides span:last-child, .ledger .to { padding-left: 1.5rem; }
.ledger, .watch, .steps { list-style: none; margin: 0; padding: 0; }
.ledger .from, .ledger .to { padding-top: 1rem; padding-bottom: .5rem; border-bottom: 1px solid var(--rule); }
.ledger .from { padding-right: 1.5rem; }
.ledger p { margin: .2rem 0 .5rem; }
.ledger .from p { color: var(--ink-2); font-size: .9375rem; }
.way { display: grid; place-items: center; background: var(--exit); color: var(--on-exit); }
.way::before { content: ""; width: .62rem; height: .62rem; border-top: .2rem solid; border-right: .2rem solid; transform: translateX(-.13rem) rotate(45deg); }
.ledger li:last-child .way { border-radius: 0 0 .5rem .5rem; }
.side { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

.watch { border-top: 2px solid var(--ink); }
.watch li { display: grid; grid-template-columns: 9.5rem minmax(0, 1fr); gap: .5rem 1.5rem; padding: 1rem 0; border-bottom: 1px solid var(--rule); }
.flag { display: flex; align-items: center; align-self: start; gap: .55rem; margin: 0; font-weight: 600; }
.mark { flex: none; display: grid; place-items: center; width: 1.45rem; height: 1.45rem; border-radius: .3rem; font: 700 .9375rem/1 var(--text); }
.warn .mark { background: var(--warn); color: var(--on-warn); }
.info .mark { box-shadow: inset 0 0 0 .1rem var(--ink-2); color: var(--ink-2); }
.watch p { margin: 0; }
.watch .names, .calls dd { display: flex; flex-wrap: wrap; gap: .3rem .4rem; max-width: none; }
.watch .names { margin-top: .6rem; }

.steps { counter-reset: step; }
.steps li { counter-increment: step; display: grid; grid-template-columns: 2.75rem minmax(0, 1fr); padding: .6rem 0; }
.steps li::before { content: counter(step); grid-row: span 2; font-size: 1.75rem; line-height: 1.5; }
.cmd { display: block; padding: .6rem .85rem; border-radius: .3rem; font-size: 1rem; white-space: pre; overflow-x: auto; overflow-wrap: normal; user-select: all; }
.steps p { margin: .35rem 0 0; color: var(--ink-2); }
.steps p::first-letter { text-transform: uppercase; }

.scroll { overflow-x: auto; }
.scroll + p { margin-top: 1rem; }
td code, th code { overflow-wrap: normal; white-space: nowrap; }
tbody th code { padding: 0; background: none; }
table { width: 100%; border-collapse: collapse; font-size: .9375rem; }
th, td { padding: .55rem 1.25rem .55rem 0; border-bottom: 1px solid var(--rule); font-weight: 400; text-align: left; vertical-align: top; }
thead th { border-bottom: 2px solid var(--ink); font-weight: 600; white-space: nowrap; vertical-align: bottom; }
th:last-child, td:last-child { padding-right: 0; }
.num { text-align: right; font-variant-numeric: tabular-nums; }
details > summary { padding: .25rem 0 .5rem; font-weight: 600; cursor: pointer; }
.calls { margin: 0; border-top: 2px solid var(--ink); }
.calls div { display: grid; grid-template-columns: 14rem minmax(0, 1fr); gap: .25rem 1.5rem; padding: .55rem 0; border-bottom: 1px solid var(--rule); }
.calls dt { font-weight: 600; }
.calls dd { margin: 0; }
footer { margin-top: 5rem; padding-top: 1rem; border-top: 2px solid var(--ink); }

@media (max-width: 46rem) {
  .sheet { padding: 2rem 1rem 3rem; }
  .counts { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .sides { display: none; }
  .ledger { border-top: 2px solid var(--ink); }
  .ledger li { grid-template-columns: minmax(0, 1fr); padding: 1rem 0; border-bottom: 1px solid var(--rule); }
  .ledger .from, .ledger .to { padding: 0; border: 0; }
  .ledger .way, .ledger li:last-child .way { width: 2.25rem; height: 2.25rem; margin: .6rem 0 .75rem; border-radius: .45rem; }
  .ledger .way::before { transform: translateY(-.13rem) rotate(135deg); }
  .side { position: static; display: block; width: auto; height: auto; overflow: visible; clip-path: none; white-space: normal; color: var(--ink-2); font-size: .8125rem; }
  .watch li, .calls div { grid-template-columns: minmax(0, 1fr); }
}
@media (max-width: 26rem) {
  .counts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media print {
  :root { --page: #fff; --ink: #000; --ink-2: #333; --rule: #999; --fill: #fff; --exit: #000; --on-exit: #000; }
  body { font-size: 10pt; }
  .sheet { max-width: none; padding: 0; }
  nav, summary { display: none; }
  .scroll { overflow: visible; }
  .way { background: none; }
  .warn .mark, .info .mark { background: none; box-shadow: inset 0 0 0 1pt #000; color: #000; }
  code { padding: 0; }
  h2 { margin-top: 2.5rem; }
  h2, h3, thead { break-after: avoid; }
  tr, li { break-inside: avoid; }
  a { color: inherit; }
  a[href^="http"]::after { content: " (" attr(href) ")"; font-size: 8pt; overflow-wrap: anywhere; }
}
`;

function table({ label, unit, head, rows }) {
  const columns = head.map((column) => (typeof column === 'string' ? { title: column, num: false } : column));
  const numeric = (column) => (column.num ? html` class="num"` : '');
  const body = html`<div class="scroll" role="region" aria-label="${label}" tabindex="0">
<table>
<thead><tr>${columns.map((column) => html`<th scope="col"${numeric(column)}>${column.title}</th>`)}</tr></thead>
<tbody>
${rows.map(
  (cells) =>
    html`<tr>${cells.map((cell, index) =>
      index === 0 ? html`<th scope="row">${cell}</th>` : html`<td${numeric(columns[index])}>${cell}</td>`,
    )}</tr>\n`,
)}</tbody>
</table>
</div>`;
  if (rows.length <= FOLD_ABOVE) return body;
  return html`<details open>\n<summary>${plural(rows.length, ...unit)}</summary>\n${body}\n</details>`;
}

function header(result) {
  const { summary } = result;
  return html`<header>
<h1>${result.project.name}</h1>
<p class="lede">What this app still depends on Base44 for, and what takes the place of each part on a stack you own.</p>
<p class="fine">Scanned on ${scanned(result).long} by ${result.tool.name} ${result.tool.version}. ${NO_RECORDS}</p>
<ul class="counts">
${summaryRows(result).map(
  (row) =>
    html`<li><b>${number(row.count)}</b> <span>${row.count === 1 ? row.one : row.many}</span>${row.note ? html` <small>${row.note}</small>` : ''}</li>\n`,
)}</ul>
<p class="fine">${sourceSentence(summary)}${summary.sdk_version ? html` The app uses version ${name(summary.sdk_version)} of the Base44 SDK.` : ''}</p>
</header>`;
}

function services(result) {
  return {
    id: 'services',
    title: 'What still runs on Base44',
    body: html`<p>Each row is something the app relies on Base44 for today, next to what does that job once the app runs on your own stack.</p>
<div class="sides" aria-hidden="true"><span>On Base44 today</span><span></span><span>On your own stack</span></div>
<ul class="ledger">
${result.dependencies.map(
  (dependency) => html`<li>
<div class="from"><span class="side">On Base44 today</span><h3>${dependency.label}</h3><p>${dependency.detail}</p></div>
<div class="way"></div>
<div class="to"><span class="side">On your own stack</span><p>${dependency.replacement}</p><p><a href="${docUrl(dependency.doc)}" aria-label="How to move: ${dependency.label}">How to move it</a></p></div>
</li>\n`,
)}</ul>`,
  };
}

function watch(result) {
  if (result.watch.length === 0) return null;
  return {
    id: 'watch',
    title: 'What to watch',
    body: html`<ul class="watch">
${result.watch.map((item) => {
  const level = levelOf(item);
  return html`<li class="${level}">
<p class="flag"><span class="mark" aria-hidden="true">${level === 'warn' ? '!' : 'i'}</span> ${LEVELS[level]}</p>
<div><p>${item.message}</p>
<p class="names">${names(item.items)}</p></div>
</li>\n`;
})}</ul>`,
  };
}

function next(result) {
  return {
    id: 'next',
    title: 'Next steps',
    body: html`<ol class="steps">
${result.next.map((step) => html`<li><code class="cmd">${step.command}</code><p>${step.why}</p></li>\n`)}</ol>`,
  };
}

function entities(result) {
  const notes = [dataFilesSentence(result.summary), result.entities.some((entity) => entity.access === 'none') ? OPEN_ENTITIES : ''].filter(Boolean);
  return {
    id: 'entities',
    title: 'Entities',
    body: html`${notes.length > 0 ? html`<p>${notes.join(' ')}</p>\n` : ''}${table({
      label: 'Entities',
      unit: ['entity', 'entities'],
      head: ['Entity', num('Fields'), 'Access rules', 'Who can read', 'Used by'],
      rows: result.entities.map((entity) => [
        name(entity.name),
        entity.fields === null ? 'unknown' : number(entity.fields),
        sentence(accessRules(entity)),
        READ_WORDS[readRule(entity)],
        usedBy(entity),
      ]),
    })}`,
  };
}

function functions(result) {
  if (result.functions.length === 0) return null;
  return {
    id: 'functions',
    title: 'Backend functions',
    body: table({
      label: 'Backend functions',
      unit: ['backend function', 'backend functions'],
      head: ['Function', num('Lines'), 'Service role', 'Entities', 'Secrets', 'Outside hosts and packages', 'Base44 services', 'Called by'],
      rows: result.functions.map((fn) => [
        name(fn.name),
        number(fn.lines),
        yesNo(fn.service_role),
        names(fn.entities),
        names(fn.secrets),
        names(outsideOf(fn)),
        sentence(servicesOf(fn)),
        sentence(calledBy(fn)),
      ]),
    }),
  };
}

function automations(result) {
  if (result.automations.length === 0) return null;
  return {
    id: 'automations',
    title: 'Automations',
    body: table({
      label: 'Automations',
      unit: ['automation', 'automations'],
      head: ['Automation', 'Runs', 'Function'],
      rows: result.automations.map((automation) => [
        name(automation.name),
        sentence(runsWhen(automation)),
        automation.function ? name(automation.function) : 'not set',
      ]),
    }),
  };
}

function agents(result) {
  if (result.agents.length === 0) return null;
  return {
    id: 'agents',
    title: 'Agents',
    body: table({
      label: 'Agents',
      unit: ['agent', 'agents'],
      head: ['Agent', 'Entities it works with'],
      rows: result.agents.map((agent) => [name(agent.name), names(agent.entities)]),
    }),
  };
}

function pages(result) {
  const { pages: list, components, sdk } = result.frontend;
  const calls = frontendCalls(sdk);
  if (list.length === 0 && components.count === 0 && calls.length === 0) return null;
  const about = componentsSentence(components);
  return {
    id: 'pages',
    title: 'Pages',
    body: html`${
      list.length > 0
        ? table({
            label: 'Pages',
            unit: ['page', 'pages'],
            head: ['Page', num('Lines'), 'Admin only', 'Entities'],
            rows: list.map((page) => [name(page.name), number(page.lines), yesNo(page.admin), names(page.entities)]),
          })
        : ''
    }${about.length > 0 ? html`\n<p>${sentence(about)}</p>` : ''}${
      calls.length > 0
        ? html`\n<h3>What the pages and components call on the Base44 SDK</h3>
<dl class="calls">
${calls.map(([label, values]) => html`<div><dt>${label}</dt><dd>${names(values)}</dd></div>\n`)}</dl>`
        : ''
    }`,
  };
}

function secrets(result) {
  if (result.secrets.length === 0) return null;
  return {
    id: 'secrets',
    title: 'Secrets to re-create',
    body: html`<p>${SECRET_VALUES}</p>\n${table({
      label: 'Secrets to re-create',
      unit: ['secret', 'secrets'],
      head: ['Secret', 'Read by'],
      rows: result.secrets.map((secret) => [name(secret.name), names(secret.functions)]),
    })}`,
  };
}

function addresses(result) {
  if (result.base44_addresses.length === 0) return null;
  return {
    id: 'addresses',
    title: 'Base44 addresses in the code',
    body: html`<p>Each of these has to point at an address of your own once the app has moved.</p>\n${table({
      label: 'Base44 addresses in the code',
      unit: ['host', 'hosts'],
      head: ['Host', num('Times in the code')],
      rows: result.base44_addresses.map((address) => [name(address.host), number(address.count)]),
    })}`,
  };
}

function problems(result) {
  if (result.problems.length === 0) return null;
  return {
    id: 'problems',
    title: 'Files that could not be read',
    body: html`<p>The scan went on without them.</p>\n${table({
      label: 'Files that could not be read',
      unit: ['file', 'files'],
      head: ['File', 'What is wrong'],
      rows: result.problems.map((problem) => [name(problem.file), problem.message]),
    })}`,
  };
}

/**
 * The scan as one web page that needs nothing else: no script, no linked style, no picture, no font
 * to load. It follows the reader's light or dark setting and prints as a plain document.
 *
 * @param {object} result the ScanResult
 * @returns {string}
 */
export function renderHtml(result) {
  const sections = [services, watch, next, entities, functions, automations, agents, pages, secrets, addresses, problems]
    .map((build) => build(result))
    .filter(Boolean);

  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="generator" content="${result.tool.name} ${result.tool.version}">
<title>${result.project.name}: ${HEADLINE}</title>
<style>${STYLE}</style>
</head>
<body>
<div class="sheet">
${header(result)}
<nav aria-label="Sections of this report">
<ul>${sections.map((section) => html`<li><a href="#${section.id}">${section.title}</a></li>`)}</ul>
</nav>
<main>
${sections.map((section) => html`<section id="${section.id}">\n<h2>${section.title}</h2>\n${section.body}\n</section>\n`)}</main>
<footer>
<p class="fine">Made by <a href="${REPOSITORY}">${result.tool.name}</a> ${result.tool.version}, an open-source tool that is not affiliated with Base44. The counts come from the exported code, so check anything that matters against your Base44 dashboard.</p>
</footer>
</div>
</body>
</html>
`.text;
}

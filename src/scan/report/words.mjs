// The words and small facts every report shares, so that the terminal, the page, the Markdown file
// and the CSV files say the same thing in the same terms.

import { REPOSITORY } from '../../version.mjs';

/** Where a `doc` of the scan result (a path in this repository) can be read. */
export const docUrl = (doc) => `${REPOSITORY}/blob/main/${doc}`;

export const number = (n) => n.toLocaleString('en-US');
export const plural = (n, one, many = `${one}s`) => `${number(n)} ${n === 1 ? one : many}`;
export const yesNo = (flag) => (flag ? 'yes' : 'no');

/** What follows the project's name in every title. */
export const HEADLINE = 'what still depends on Base44';
export const NO_RECORDS = 'Everything in this report was read from the exported code: counts and names, never a record.';
export const OPEN_ENTITIES = 'On Base44 an entity with no access rules is open: every user of the app can read and change every record in it.';
export const SECRET_VALUES = 'The values cannot be exported. Copy each one by hand from the Base44 dashboard into the secrets of your new functions.';
export const LEVELS = { warn: 'Check first', info: 'Good to know' };
/** The level of a watch item: `warn`, or `info` for everything else. */
export const levelOf = (item) => (item.level === 'warn' ? 'warn' : 'info');

/**
 * A name read from the code, as opposed to words of ours. A sentence is a list of plain strings and
 * of these, and each report sets the names apart in its own way.
 */
export const code = (value) => ({ code: String(value) });

/** `['a', 'b']` → the two names with a comma between them. */
export function codeList(values) {
  return values.flatMap((value, index) => (index === 0 ? [code(value)] : [', ', code(value)]));
}

const sentences = (parts) => parts.flatMap((part, index) => (index === 0 ? part : [', ', ...part]));

function orList(words) {
  return words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** When the scan ran, in UTC: `{day: '2026-12-01', time: '12:00', long: '1 December 2026'}`. */
export function scanned(result) {
  const at = new Date(result.scanned_at);
  const iso = at.toISOString();
  return { day: iso.slice(0, 10), time: iso.slice(11, 16), long: `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}` };
}

/** The six counts of the summary, in the order every report shows them. */
export function summaryRows({ summary }) {
  const lines = (count, n) => (count > 0 ? plural(n, 'line') : '');
  return [
    { one: 'Entity', many: 'Entities', count: summary.entities, note: summary.entity_source === 'code' ? '' : plural(summary.fields, 'field') },
    { one: 'Backend function', many: 'Backend functions', count: summary.functions, note: lines(summary.functions, summary.function_lines) },
    { one: 'Automation', many: 'Automations', count: summary.automations, note: '' },
    { one: 'Agent', many: 'Agents', count: summary.agents, note: '' },
    { one: 'Page', many: 'Pages', count: summary.pages, note: lines(summary.pages, summary.page_lines) },
    { one: 'Component', many: 'Components', count: summary.components, note: lines(summary.components, summary.component_lines) },
  ];
}

const SOURCES = {
  'entity-files': 'The entity list was read from the entity files.',
  'apps-api': "The entity list was read from Base44's Apps API, because the export has no entity files.",
  code: 'The export has no entity files, so the entity list was inferred from the code.',
};

/** One sentence on where the entity list came from. */
export const sourceSentence = (summary) => SOURCES[summary.entity_source];

/** Who can read an entity, as one word: `open`, `rule`, `closed`, `built-in` or `unknown`. */
export function readRule(entity) {
  if (entity.access === 'built-in' || entity.access === 'unknown') return entity.access;
  return entity.rls ? entity.rls.read : 'open';
}

export const READ_WORDS = {
  open: 'every user of the app',
  rule: 'a rule decides',
  closed: 'the service role only',
  'built-in': "Base44's own rules",
  unknown: 'unknown',
};

/** The access rules of an entity, as a sentence: `none`, `rules`, `rules; field rules on …`. */
export function accessRules(entity) {
  const fields = entity.rls?.field_rules ?? [];
  return fields.length > 0 ? [`${entity.access}; field rules on `, ...codeList(fields)] : [entity.access];
}

/** Where an entity is used, as counts: `4 frontend files, 3 functions, 1 agent`. */
export function usedBy(entity) {
  const uses = [
    [entity.used_in.frontend.length, 'frontend file'],
    [entity.used_in.functions.length, 'function'],
    [entity.used_in.automations.length, 'automation'],
    [entity.used_in.agents.length, 'agent'],
    [entity.used_in.other.length, 'other file'],
  ];
  const parts = uses.filter(([count]) => count > 0).map(([count, word]) => plural(count, word));
  return parts.length > 0 ? parts.join(', ') : 'nothing in the code';
}

/** What calls a function, as a sentence. */
export function calledBy(fn) {
  const callers = [
    ...fn.called_by.frontend.map((file) => [code(file)]),
    ...fn.called_by.functions.map((name) => ['the function ', code(name)]),
    ...fn.called_by.automations.map((name) => ['the automation ', code(name)]),
  ];
  if (callers.length === 0) return [fn.note ? `nothing in the code: ${fn.note}` : 'nothing in the code'];
  return sentences(callers);
}

/** The Base44 services a function calls: the built-in integrations, and other functions. */
export function servicesOf(fn) {
  return sentences([...fn.integrations.map((name) => [code(name)]), ...fn.invokes.map((name) => ['the function ', code(name)])]);
}

/** What a function reaches outside Base44: hosts first, then packages. */
export const outsideOf = (fn) => [...fn.hosts, ...fn.packages];

const EVENT_WORDS = { create: 'created', update: 'updated', delete: 'deleted' };

/** When an automation runs, as a sentence. */
export function runsWhen(automation) {
  if (automation.trigger === 'scheduled') return automation.schedule ? ['on a schedule: ', code(automation.schedule)] : ['on a schedule'];
  if (!automation.entity) return ['on a data change'];
  const events = automation.events.map((event) => EVENT_WORDS[event] ?? event);
  return ['when a ', code(automation.entity), events.length > 0 ? ` record is ${orList(events)}` : ' record changes'];
}

/** What the pages and components call on the SDK, one named list per kind of call; empty lists are left out. */
export function frontendCalls(sdk) {
  return [
    ['Entity methods', sdk.methods],
    ['Sign-in and user calls', sdk.auth],
    ['Backend functions called', sdk.functions_invoked],
    ['Built-in integrations', sdk.integrations],
    ['Live updates on', sdk.subscribe],
    ['Agent calls', sdk.agents],
    ['Connectors', sdk.connectors],
  ].filter(([, values]) => values.length > 0);
}

/** One sentence about the components, or nothing when the app has none. */
export function componentsSentence({ count, lines, using_sdk: usingSdk }) {
  if (count === 0) return [];
  const sentence = [`The app also has ${plural(count, 'component')} (${plural(lines, 'line')}).`];
  if (usingSdk.length > 0) {
    sentence.push(` ${number(usingSdk.length)} of them ${usingSdk.length === 1 ? 'calls' : 'call'} the Base44 SDK: `, ...codeList(usingSdk.map((item) => item.name)), '.');
  }
  return sentence;
}

/** One sentence about JSON files in the entities folder that describe no entity, or nothing. */
export function dataFilesSentence({ data_files: count }) {
  if (count === 0) return '';
  return `${plural(count, 'JSON file')} in the entities folder ${count === 1 ? 'does' : 'do'} not describe an entity and ${count === 1 ? 'was' : 'were'} left out.`;
}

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
  codeList,
  componentsSentence,
  dataFilesSentence,
  docUrl,
  frontendCalls,
  levelOf,
  number,
  outsideOf,
  readRule,
  runsWhen,
  scanned,
  servicesOf,
  sourceSentence,
  summaryRows,
  usedBy,
  yesNo,
} from './words.mjs';

const oneLine = (value) => String(value).replace(/\s*[\r\n]+\s*/g, ' ');

/** Words that did not come from us: the characters Markdown gives a meaning to are escaped. */
const plain = (value) => oneLine(value).replace(/[\\`*_[\]<>]/g, '\\$&');

/** A name from the code, as a code span that no backtick inside it can close. */
function span(value) {
  const text = oneLine(value);
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)) + 1);
  const pad = /^`|`$|^\s*$/.test(text) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** A sentence from words.mjs: our words as they are, names as code spans. */
const sentence = (parts) => parts.map((part) => (typeof part === 'string' ? part : span(part.code))).join('');
const spans = (values) => sentence(codeList(values));

/** A table. A pipe inside a cell is escaped here, once, whatever the cell holds. */
function table(head, rows, right = []) {
  const line = (cells) => `| ${cells.map((cell) => String(cell).replace(/\|/g, '\\|')).join(' | ')} |`;
  const rule = head.map((_, index) => (right.includes(index) ? '---:' : '---'));
  return [line(head), `| ${rule.join(' | ')} |`, ...rows.map(line)].join('\n');
}

/**
 * The scan as a Markdown document: the same sections as the page, as tables that read well in a
 * repository, an issue or a chat.
 *
 * @param {object} result the ScanResult
 * @returns {string}
 */
export function renderMarkdown(result) {
  const { summary, frontend } = result;
  const when = scanned(result);
  const blocks = [];
  const section = (title, ...parts) => blocks.push(`## ${title}`, ...parts);

  blocks.push(
    `# ${plain(result.project.name)}: ${HEADLINE}`,
    `Scanned on ${when.day} at ${when.time} UTC by ${result.tool.name} ${result.tool.version}. ${NO_RECORDS}`,
  );

  section(
    'Summary',
    table(['Part of the app', 'How many', 'Size'], summaryRows(result).map((row) => [row.many, number(row.count), row.note]), [1]),
    [sourceSentence(summary), summary.sdk_version ? `The app uses version ${span(summary.sdk_version)} of the Base44 SDK.` : '']
      .filter(Boolean)
      .join(' '),
  );

  section(
    'What still runs on Base44',
    table(
      ['Service', 'Where it is used today', 'What replaces it', 'Guide'],
      result.dependencies.map((dependency) => [
        oneLine(dependency.label),
        plain(dependency.detail),
        oneLine(dependency.replacement),
        `[How to move it](${docUrl(dependency.doc)})`,
      ]),
    ),
  );

  if (result.watch.length > 0) {
    section(
      'What to watch',
      result.watch
        .map((item) => `- **${LEVELS[levelOf(item)]}.** ${oneLine(item.message)}\n  - ${item.items.map(span).join(', ')}`)
        .join('\n'),
    );
  }

  section('Next steps', result.next.map((step, index) => `${index + 1}. ${span(step.command)} ${oneLine(step.why)}.`).join('\n'));

  section(
    'Entities',
    [dataFilesSentence(summary), result.entities.some((entity) => entity.access === 'none') ? OPEN_ENTITIES : ''].filter(Boolean).join(' '),
    table(
      ['Entity', 'Fields', 'Access rules', 'Who can read', 'Used by'],
      result.entities.map((entity) => [
        span(entity.name),
        entity.fields === null ? 'unknown' : number(entity.fields),
        sentence(accessRules(entity)),
        READ_WORDS[readRule(entity)],
        usedBy(entity),
      ]),
      [1],
    ),
  );

  if (result.functions.length > 0) {
    section(
      'Backend functions',
      table(
        ['Function', 'Lines', 'Service role', 'Entities', 'Secrets', 'Outside hosts and packages', 'Base44 services', 'Called by'],
        result.functions.map((fn) => [
          span(fn.name),
          number(fn.lines),
          yesNo(fn.service_role),
          spans(fn.entities),
          spans(fn.secrets),
          spans(outsideOf(fn)),
          sentence(servicesOf(fn)),
          sentence(calledBy(fn)),
        ]),
        [1],
      ),
    );
  }

  if (result.automations.length > 0) {
    section(
      'Automations',
      table(
        ['Automation', 'Runs', 'Function'],
        result.automations.map((automation) => [
          span(automation.name),
          sentence(runsWhen(automation)),
          automation.function ? span(automation.function) : 'not set',
        ]),
      ),
    );
  }

  if (result.agents.length > 0) {
    section('Agents', table(['Agent', 'Entities it works with'], result.agents.map((agent) => [span(agent.name), spans(agent.entities)])));
  }

  const calls = frontendCalls(frontend.sdk);
  if (frontend.pages.length > 0 || frontend.components.count > 0 || calls.length > 0) {
    section(
      'Pages',
      frontend.pages.length > 0
        ? table(
            ['Page', 'Lines', 'Admin only', 'Entities'],
            frontend.pages.map((page) => [span(page.name), number(page.lines), yesNo(page.admin), spans(page.entities)]),
            [1],
          )
        : '',
      sentence(componentsSentence(frontend.components)),
      calls.length > 0
        ? `What the pages and components call on the Base44 SDK:\n\n${calls.map(([label, values]) => `- ${label}: ${spans(values)}`).join('\n')}`
        : '',
    );
  }

  if (result.secrets.length > 0) {
    section(
      'Secrets to re-create',
      SECRET_VALUES,
      table(['Secret', 'Read by'], result.secrets.map((secret) => [span(secret.name), spans(secret.functions)])),
    );
  }

  if (result.base44_addresses.length > 0) {
    section(
      'Base44 addresses in the code',
      'Each of these has to point at an address of your own once the app has moved.',
      table(['Host', 'Times in the code'], result.base44_addresses.map((address) => [span(address.host), number(address.count)]), [1]),
    );
  }

  if (result.problems.length > 0) {
    section(
      'Files that could not be read',
      'The scan went on without them.',
      table(['File', 'What is wrong'], result.problems.map((problem) => [span(problem.file), plain(problem.message)])),
    );
  }

  blocks.push(
    '---',
    `Made by [${result.tool.name}](${REPOSITORY}) ${result.tool.version}, an open-source tool that is not affiliated with Base44. ` +
      'The counts come from the exported code, so check anything that matters against your Base44 dashboard.',
  );

  return `${blocks.filter(Boolean).join('\n\n')}\n`;
}

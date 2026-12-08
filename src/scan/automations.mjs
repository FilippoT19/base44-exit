import { JSON_FILE, baseName, inFolder, isObject, readJsonFile } from './entities.mjs';

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const text = (...values) => values.find((value) => typeof value === 'string' && value.trim() !== '') ?? null;

/** Every string stored under one of the given keys, anywhere in a JSON value, in document order. */
function collect(value, keys, found = [], depth = 0) {
  if (depth > 40) return found;
  if (Array.isArray(value)) {
    for (const item of value) collect(item, keys, found, depth + 1);
  } else if (isObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      if (keys.includes(key) && typeof inner === 'string' && inner.trim() !== '') found.push(inner);
      else collect(inner, keys, found, depth + 1);
    }
  }
  return found;
}

/**
 * Read the automations: `.json` and `.jsonc` files in a folder named `workflows` or `automations`.
 *
 * Base44 has written these files in more than one shape over time, so the reader looks for the facts
 * by key (trigger type, schedule, entity, events, function) instead of expecting one layout.
 *
 * @returns {{name: string, file: string, trigger: 'scheduled'|'entity', schedule: string|null,
 *   entity: string|null, events: string[], function: string|null, functions: string[]}[]} sorted by name
 */
export function readAutomations(project, problems) {
  const automations = [];
  for (const rel of project.list()) {
    if (!JSON_FILE.test(rel) || !inFolder(rel, ['workflows', 'automations'])) continue;
    const parsed = readJsonFile(project, rel, problems);
    if (!parsed.ok || !isObject(parsed.value)) continue;
    automations.push(describeAutomation(parsed.value, rel));
  }
  return automations.sort(byName);
}

function describeAutomation(doc, rel) {
  const trigger = isObject(doc.trigger) ? doc.trigger : {};
  const config = isObject(trigger.config) ? trigger.config : trigger;
  const pick = (...keys) => text(...keys.flatMap((key) => [config[key], trigger[key], doc[key]]));

  const type = pick('trigger_type', 'type', 'automation_type');
  const entity = pick('entity_name', 'entity');
  let kind = entity ? 'entity' : 'scheduled';
  if (type && /sched|cron|time|interval|recurr/i.test(type)) kind = 'scheduled';
  else if (type && /entity|record|data/i.test(type)) kind = 'entity';

  let schedule = null;
  if (kind === 'scheduled') {
    schedule = pick('cron_expression', 'cron', 'schedule');
    if (!schedule && config.interval_value != null && text(config.interval_unit)) {
      schedule = `every ${config.interval_value} ${config.interval_unit}`;
    }
    if (!schedule && text(config.one_time_date)) schedule = `once at ${config.one_time_date}`;
  }
  const events = [config.events, config.event_types, doc.events, doc.event_types].find(Array.isArray) ?? [];

  const functions = [...new Set(collect(doc, ['function_name', 'functionName']))];
  if (functions.length === 0 && text(doc.function)) functions.push(doc.function);

  return {
    name: text(doc.name) ?? baseName(rel),
    file: rel,
    trigger: kind,
    schedule,
    entity: kind === 'entity' ? entity : null,
    events: kind === 'entity' ? events.filter((event) => typeof event === 'string') : [],
    function: functions[0] ?? null,
    functions,
  };
}

/**
 * Read the agents: `.json` and `.jsonc` files in a folder named `agents`.
 *
 * @returns {{name: string, file: string, entities: string[]}[]} sorted by name
 */
export function readAgents(project, problems) {
  const agents = [];
  for (const rel of project.list()) {
    if (!JSON_FILE.test(rel) || !inFolder(rel, ['agents'])) continue;
    const parsed = readJsonFile(project, rel, problems);
    if (!parsed.ok || !isObject(parsed.value)) continue;
    agents.push({
      name: text(parsed.value.name) ?? baseName(rel),
      file: rel,
      entities: [...new Set(collect(parsed.value, ['entity_name']))].sort(),
    });
  }
  return agents.sort(byName);
}

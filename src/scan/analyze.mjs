import path from 'node:path';

import { Failure } from '../core/errors.mjs';
import { VERSION } from '../version.mjs';
import { readAgents, readAutomations } from './automations.mjs';
import { builtInUser, entitiesFromApi, inferredEntity, isObject, readEntityFiles, readJsonFile } from './entities.mjs';
import { isFrontendFile, readFrontend } from './frontend.mjs';
import { findFunctions } from './functions.mjs';
import { INTEGRATION_SERVICE, PRIVATE_FILE_CALLS, REPLACEMENTS } from './replacements.mjs';
import { CODE_FILE, countLines, findHosts, isBase44Host, isTestFile, mergeFacts, prepare, readCode } from './sdkcalls.mjs';

const UNCALLED_NOTE = 'may be a webhook or scheduled job';

const sorted = (values) => [...values].sort();
const sum = (values) => values.reduce((total, value) => total + value, 0);
const total = (map) => sum([...map.values()]);
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const quoteArg = (value) => (/^[\w@%+=:,./-]+$/.test(value) ? value : `"${value.replace(/(["\\$`])/g, '\\$1')}"`);

/** A path the way it is typed from the working folder: `./my-app` when it is inside it, in full otherwise. */
function pathFrom(cwd, target) {
  if (!cwd) return target;
  const relative = path.relative(cwd, target);
  if (relative === '') return '.';
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return target;
  return `./${relative.split(path.sep).join('/')}`;
}

/**
 * Analyse an exported Base44 project: what it is made of, and what it still depends on Base44 for.
 * Reads code and configuration only; it never sees a record.
 *
 * @param {Awaited<ReturnType<import('./project.mjs').openProject>>} project
 * @param {object} [options]
 * @param {unknown} [options.apiSchemas] entity schemas from the Apps API, used when the export has no entity files
 * @param {Date} [options.now]
 * @param {string} [options.cwd] the working folder, so that the next commands can name the project relative to it
 * @returns the ScanResult
 */
export function runScan(project, { apiSchemas = null, now = new Date(), cwd = null } = {}) {
  const problems = [];
  const files = project.list();

  // ---- configuration files
  const packageJson = readOptionalJson(project, files, ['package.json'], problems);
  const appConfig = readOptionalJson(project, files, ['base44/config.jsonc', 'base44/config.json'], problems);
  const dependencies = { ...packageJson?.devDependencies, ...packageJson?.dependencies };
  const packageSdk = typeof dependencies['@base44/sdk'] === 'string' ? dependencies['@base44/sdk'] : null;

  // ---- where the entity list comes from: the entity files, then the Apps API, then the code
  const fromFiles = readEntityFiles(project, problems);
  const fromApi = fromFiles.entities.length === 0 ? entitiesFromApi(apiSchemas) : [];
  const known = fromFiles.entities.length > 0 ? fromFiles.entities : fromApi.length > 0 ? fromApi : null;
  const entitySource = fromFiles.entities.length > 0 ? 'entity-files' : fromApi.length > 0 ? 'apps-api' : 'code';
  const entityNames = known ? new Set([...known.map((entity) => entity.name), 'User']) : null;

  // ---- the code, read twice: once for the names files hand on to each other, once for the calls
  const codeFiles = files.filter((rel) => CODE_FILE.test(rel) && !isTestFile(rel));
  const prepared = new Map();
  for (const rel of codeFiles) {
    const source = project.read(rel);
    prepared.set(rel, { lines: countLines(source), ...prepare(source) });
  }
  const functionList = findFunctions(codeFiles);
  const functionNames = new Set(functionList.map((fn) => fn.name));
  const ownerOf = new Map();
  for (const fn of functionList) for (const rel of fn.files) ownerOf.set(rel, fn.name);

  const aliases = new Map();
  for (const { handOns } of prepared.values()) {
    for (const alias of handOns) if (!aliases.has(alias.name)) aliases.set(alias.name, alias);
  }
  const facts = new Map();
  for (const [rel, file] of prepared) facts.set(rel, readCode(file, { aliases, functionNames, entityNames }));
  const placeOf = (rel) => (ownerOf.has(rel) ? 'functions' : isFrontendFile(rel) ? 'frontend' : 'other');

  const automations = readAutomations(project, problems);
  const agents = readAgents(project, problems);

  // ---- is this a Base44 export at all?
  const usesSdk = packageSdk !== null || [...facts.values()].some((fact) => fact.usesSdk);
  const base44Folder = files.some((rel) => /(?:^|\/)base44\//i.test(rel));
  const backend = functionList.length + automations.length + agents.length > 0;
  if (fromFiles.entities.length === 0 && !usesSdk && !(base44Folder && backend)) {
    throw new Failure('This does not look like a Base44 export.', {
      hint:
        `Looked in ${project.root} for entity files (base44/entities/*.jsonc), backend functions ` +
        '(base44/functions/<name>/entry.ts), automations (base44/workflows) and code that imports @base44/sdk, ' +
        'and found none of them. Pass the folder or the .zip file that holds the code you exported from Base44.',
    });
  }

  // ---- who uses which entity
  const uses = new Map();
  const usesOf = (name) => {
    if (!uses.has(name)) {
      uses.set(name, { frontend: new Set(), functions: new Set(), other: new Set(), automations: new Set(), agents: new Set(), methods: new Set() });
    }
    return uses.get(name);
  };
  for (const [rel, fact] of facts) {
    const place = placeOf(rel);
    for (const [name, use] of fact.entities) {
      const into = usesOf(name);
      into[place].add(place === 'functions' ? ownerOf.get(rel) : rel);
      for (const method of use.methods) into.methods.add(method);
    }
  }
  for (const automation of automations) if (automation.entity) usesOf(automation.entity).automations.add(automation.name);
  for (const agent of agents) for (const name of agent.entities) usesOf(name).agents.add(agent.name);

  const listed = known ? [...known] : [...uses.keys()].map(inferredEntity);
  if (!listed.some((entity) => entity.name === 'User')) listed.push(known ? builtInUser() : inferredEntity('User'));
  const entities = listed
    .map((entity) => {
      const use = uses.get(entity.name);
      const usedIn = {
        frontend: sorted(use?.frontend ?? []),
        functions: sorted(use?.functions ?? []),
        other: sorted(use?.other ?? []),
        automations: sorted(use?.automations ?? []),
        agents: sorted(use?.agents ?? []),
      };
      return {
        ...entity,
        used_in: usedIn,
        methods: sorted(use?.methods ?? []),
        referenced: Object.values(usedIn).some((list) => list.length > 0),
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // ---- backend functions
  const functions = functionList.map((fn) => {
    const merged = mergeFacts(fn.files.map((rel) => facts.get(rel)));
    return {
      name: fn.name,
      file: fn.file,
      lines: prepared.get(fn.file).lines,
      style: fn.style,
      service_role: merged.serviceRole,
      entities: sorted(merged.entities.keys()),
      secrets: sorted(merged.secrets),
      hosts: sorted(merged.hosts),
      packages: sorted(merged.packages),
      invokes: sorted(merged.invokes.keys()).filter((name) => name !== fn.name),
      integrations: sorted(merged.integrations.keys()),
      called_by: { frontend: [], functions: [], automations: [] },
      note: null,
    };
  });
  const functionByName = new Map(functions.map((fn) => [fn.name, fn]));
  for (const [rel, fact] of facts) {
    const place = placeOf(rel);
    if (place === 'other') continue;
    const caller = place === 'functions' ? ownerOf.get(rel) : rel;
    for (const name of fact.invokes.keys()) {
      const callers = functionByName.get(name)?.called_by[place];
      if (callers && name !== caller && !callers.includes(caller)) callers.push(caller);
    }
  }
  for (const automation of automations) {
    for (const name of automation.functions) {
      const callers = functionByName.get(name)?.called_by.automations;
      if (callers && !callers.includes(automation.name)) callers.push(automation.name);
    }
  }
  for (const fn of functions) {
    for (const callers of Object.values(fn.called_by)) callers.sort();
    if (Object.values(fn.called_by).every((callers) => callers.length === 0)) fn.note = UNCALLED_NOTE;
  }

  // ---- the frontend
  const frontend = readFrontend(
    codeFiles.filter((rel) => placeOf(rel) === 'frontend').map((rel) => ({ rel, lines: prepared.get(rel).lines, facts: facts.get(rel) })),
  );

  // ---- secrets, by the functions that read them (a file in the browser has none)
  const secretUsers = new Map();
  for (const [rel, fact] of facts) {
    const place = placeOf(rel);
    if (place === 'frontend') continue;
    for (const name of fact.secrets) {
      if (!secretUsers.has(name)) secretUsers.set(name, new Set());
      if (place === 'functions') secretUsers.get(name).add(ownerOf.get(rel));
    }
  }
  const secrets = sorted(secretUsers.keys()).map((name) => ({ name, functions: sorted(secretUsers.get(name)) }));

  // ---- Base44 addresses written into the code and the pages
  const addressCounts = new Map();
  for (const fact of facts.values()) {
    for (const [host, n] of fact.base44Hosts) addressCounts.set(host, (addressCounts.get(host) ?? 0) + n);
  }
  for (const rel of files) {
    if (!/\.(?:html?|css)$/i.test(rel)) continue;
    for (const host of findHosts(project.read(rel))) {
      if (isBase44Host(host)) addressCounts.set(host, (addressCounts.get(host) ?? 0) + 1);
    }
  }
  const base44Addresses = [...addressCounts]
    .map(([host, n]) => ({ host, count: n }))
    .sort((a, b) => b.count - a.count || (a.host < b.host ? -1 : 1));

  const functionSdk = mostCommon(functionList.map((fn) => facts.get(fn.file).sdkVersion).filter(Boolean));
  const summary = {
    entities: entities.length,
    data_files: fromFiles.dataFiles.length,
    fields: sum(entities.map((entity) => entity.fields ?? 0)),
    functions: functions.length,
    function_lines: sum(functions.map((fn) => fn.lines)),
    automations: automations.length,
    agents: agents.length,
    pages: frontend.pages.length,
    page_lines: sum(frontend.pages.map((page) => page.lines)),
    components: frontend.components.count,
    component_lines: frontend.components.lines,
    sdk_version: packageSdk ?? functionSdk,
    entity_source: entitySource,
  };

  const rootName = project.root.split(/[\\/]/).filter(Boolean).pop() ?? 'app';
  return {
    tool: { name: 'base44-exit', version: VERSION },
    scanned_at: now.toISOString(),
    project: {
      name: textOf(appConfig?.name) ?? textOf(packageJson?.name) ?? rootName.replace(/\.zip$/i, ''),
      root: project.root,
      kind: project.kind,
    },
    summary,
    entities,
    functions,
    automations: automations.map(({ functions: called, ...automation }) => automation),
    agents,
    frontend,
    dependencies: listDependencies({ facts, entities, functions, automations, agents, base44Addresses, summary }),
    secrets,
    base44_addresses: base44Addresses,
    watch: listWatch({ facts, entities, functions, secrets, entitySource }),
    problems: problems.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0)),
    next: [
      { command: 'base44-exit init', why: 'writes base44-exit.config.json and .env.example in this folder' },
      {
        command: `base44-exit door ${quoteArg(pathFrom(cwd, project.root))}`,
        why: `writes the read-only export function for the ${count(entities.length, 'entity', 'entities')} found here`,
      },
      { command: 'base44-exit pull', why: 'copies every record and user into ./base44-export, once the door is switched on' },
    ],
  };
}

const textOf = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

function readOptionalJson(project, files, candidates, problems) {
  const rel = candidates.find((candidate) => files.includes(candidate));
  if (!rel) return null;
  const parsed = readJsonFile(project, rel, problems);
  return parsed.ok && isObject(parsed.value) ? parsed.value : null;
}

function mostCommon(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null;
}

/** "What still runs on Base44": one row per service in use, in the order of REPLACEMENTS. */
function listDependencies({ facts, entities, functions, automations, agents, base44Addresses, summary }) {
  const tally = () => ({ uses: 0, files: 0, names: new Set() });
  const seen = { database: tally(), auth: tally(), live: tally(), agents: tally(), connectors: tally() };
  for (const service of new Set(Object.values(INTEGRATION_SERVICE))) seen[service] = tally();

  for (const fact of facts.values()) {
    const inFile = new Map();
    const add = (service, n, name) => {
      if (n === 0) return;
      inFile.set(service, (inFile.get(service) ?? 0) + n);
      if (name) seen[service].names.add(name);
    };
    add('database', sum([...fact.entities.values()].map((use) => use.sites)));
    add('auth', total(fact.auth));
    for (const [entity, n] of fact.subscribe) add('live', n, entity);
    add('agents', total(fact.agents));
    add('connectors', total(fact.connectors));
    for (const [name, n] of fact.integrations) add(INTEGRATION_SERVICE[name] ?? 'connectors', n, name);
    for (const [service, n] of inFile) {
      seen[service].uses += n;
      seen[service].files += 1;
    }
  }

  const calls = (service) => `${count(seen[service].uses, 'call')} in ${count(seen[service].files, 'file')}`;
  const named = (service) => `${sorted(seen[service].names).join(', ')}: ${calls(service)}`;
  const scheduled = automations.filter((automation) => automation.trigger === 'scheduled').length;
  const addresses = sum(base44Addresses.map((address) => address.count));

  const rows = {
    database: entities.length > 1 || seen.database.uses > 0
      ? { uses: seen.database.uses, files: seen.database.files, detail: `${count(entities.length, 'entity', 'entities')}; ${calls('database')}` }
      : null,
    auth: seen.auth.uses > 0 ? { uses: seen.auth.uses, files: seen.auth.files, detail: calls('auth') } : null,
    functions: functions.length > 0
      ? { uses: functions.length, files: functions.length, detail: `${count(functions.length, 'function')}, ${count(summary.function_lines, 'line')}` }
      : null,
    automations: automations.length > 0
      ? { uses: automations.length, files: automations.length, detail: `${scheduled} on a schedule, ${automations.length - scheduled} on a data change` }
      : null,
    live: seen.live.uses > 0
      ? { uses: seen.live.uses, files: seen.live.files, detail: `${sorted(seen.live.names).join(', ')}: ${count(seen.live.uses, 'subscription')}` }
      : null,
    agents: agents.length > 0 || seen.agents.uses > 0
      ? { uses: agents.length + seen.agents.uses, files: seen.agents.files, detail: `${count(agents.length, 'agent')}; ${calls('agents')}` }
      : null,
    connectors: seen.connectors.uses > 0
      ? { uses: seen.connectors.uses, files: seen.connectors.files, detail: seen.connectors.names.size > 0 ? named('connectors') : calls('connectors') }
      : null,
    hosting: {
      uses: addresses,
      files: 0,
      detail: addresses > 0
        ? `the app is served by Base44; ${count(addresses, 'Base44 address', 'Base44 addresses')} written into the code`
        : 'the app is served by Base44',
    },
  };
  for (const service of new Set(Object.values(INTEGRATION_SERVICE))) {
    rows[service] = seen[service].uses > 0 ? { uses: seen[service].uses, files: seen[service].files, detail: named(service) } : null;
  }

  return Object.keys(REPLACEMENTS)
    .filter((service) => rows[service])
    .map((service) => ({ service, label: REPLACEMENTS[service].label, ...rows[service], replacement: REPLACEMENTS[service].replacement, doc: REPLACEMENTS[service].doc }));
}

/** "What to watch": the things that change how the move has to be done. Warnings first. */
function listWatch({ facts, entities, functions, secrets, entitySource }) {
  const watch = [];
  const add = (level, code, items, message) => {
    if (items.length > 0) watch.push({ level, code, message, items });
  };
  const names = (list) => list.map((item) => item.name);
  const these = (n, one, many) => (n === 1 ? one : many);

  if (entitySource === 'code') {
    const inferred = names(entities);
    add('warn', 'entity-list-inferred', inferred,
      `The export has no entity files, so the list of ${inferred.length} was inferred from code: an entity nobody references is missing from this list. ` +
        'Pass --app-id with an access token to read the full list from Base44, and check it against the dashboard.');
  }

  const open = names(entities.filter((entity) => entity.access === 'none'));
  add('warn', 'open-entities', open,
    `${count(open.length, 'entity has', 'entities have')} no access rules, or rules that allow everything. On Base44 a missing rule means allowed, ` +
      `so every user of the app can read and change every record here. Decide who should see ${these(open.length, 'it', 'them')} before the tables are created.`);

  const guarded = names(entities.filter((entity) => entity.name !== 'User' && entity.rls && (entity.rls.read !== 'open' || entity.rls.field_rules.length > 0)));
  add('warn', 'read-rules', guarded,
    `${count(guarded.length, 'entity limits', 'entities limit')} who can read ${these(guarded.length, 'it', 'them')}. An access token only sees the rows its user may read, ` +
      'so counts and copies taken that way come out short. The door reads as the service role and sees every row.');

  const privileged = names(functions.filter((fn) => fn.service_role));
  add('warn', 'service-role', privileged,
    `${count(privileged.length, 'function uses', 'functions use')} the service role, which bypasses every access rule. On your own stack ` +
      `${these(privileged.length, 'it needs', 'they need')} the secret key and ${these(privileged.length, 'its', 'their')} own check of who is calling.`);

  const privateCalls = PRIVATE_FILE_CALLS.filter((call) => [...facts.values()].some((fact) => fact.integrations.has(call)));
  const privateFiles = sorted([...facts].filter(([, fact]) => privateCalls.some((call) => fact.integrations.has(call))).map(([rel]) => rel));
  add('warn', 'private-files', privateFiles,
    `${count(privateFiles.length, 'file uses', 'files use')} private uploads (${privateCalls.join(', ')}). Private files are reached through signed ` +
      'addresses that expire, so they need their own copy step and a private bucket.');

  const secretNames = names(secrets);
  add('info', 'secrets', secretNames,
    `${count(secretNames.length, 'secret is', 'secrets are')} read by the backend functions. The values cannot be exported: copy ` +
      `${these(secretNames.length, 'it', 'them')} by hand from the Base44 dashboard into your new function secrets.`);

  const uncalled = names(functions.filter((fn) => fn.note === UNCALLED_NOTE));
  add('info', 'uncalled-functions', uncalled,
    `${count(uncalled.length, 'function is', 'functions are')} called by nothing in the code. Each ${UNCALLED_NOTE} set up outside the code, ` +
      'so check the dashboard before leaving one behind.');

  if (entitySource !== 'code') {
    const unused = names(entities.filter((entity) => !entity.referenced && entity.name !== 'User'));
    add('info', 'unreferenced-entities', unused,
      `${count(unused.length, 'entity is', 'entities are')} never referenced in the code: ${these(unused.length, 'a candidate', 'candidates')} not to migrate. ` +
        'Confirm with the record counts after "base44-exit pull" before dropping anything.');
  }
  return watch;
}

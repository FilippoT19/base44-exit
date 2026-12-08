// Every pattern the scanner uses to recognise the Base44 SDK in code lives in this file.
//
// The scanner reads text with patterns; it does not parse JavaScript. That keeps it small and lets it
// read JSX and TypeScript alike. Where a pattern has to guess, it guesses towards "this is in use":
// a call that is missed could lead someone to leave data behind, while one counted twice only costs
// a second look.

const ID = '[A-Za-z_$][\\w$]*';
/** A dot between two names, with optional chaining and spacing: `a.b`, `a?.b`, `a\n  .b`. */
const DOT = '\\s*\\??\\.\\s*';
/** Not in the middle of a longer name. */
const WORD_START = '(?<![\\w$])';
/** Not in the middle of a longer name and not a property of something else. */
const FREE_NAME = '(?<![\\w$.])';

const SDK_PACKAGE = /@base44\/sdk/;
const CLIENT_MODULE = /(?:^|\/)base44Client(?:\.[a-z]+)?$/i;
const MODULE_EXTENSION = /\.[cm]?[jt]sx?$/i;

const STATIC_IMPORT = /(?<![\w$.])import\s+(?:type\s+)?((?:[\w$*\s,]|\{[^}]*\})+?)\s*from\s*(['"])([^'"\n]+)\2/g;
const BARE_IMPORT = /(?<![\w$.])import\s*(['"])([^'"\n]+)\1/g;
const DYNAMIC_IMPORT = /(?<![\w$.])import\s*\(\s*(['"`])([^'"`\n]+)\1\s*\)/g;

/** `.entities.Name`, `.entities['Name']`, each with the method called on it when there is one. */
const ENTITY_ACCESS =
  /\.\s*entities(?:\s*\??\.\s*([A-Za-z_$][\w$]*)|\s*(?:\?\.)?\s*\[\s*(['"`])([^'"`\]\n]+)\2\s*\])(?:\s*\??\.\s*([A-Za-z_$][\w$]*)\s*\()?/g;
/** The chain of names that ends right before a position: `base44.asServiceRole` in `base44.asServiceRole.entities`. */
const RECEIVER = /([A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*)*)\s*\??$/;

const ADMIN_CHECK =
  /\brole\s*(?:!==?|===?)\s*['"`]admin['"`]|['"`]admin['"`]\s*(?:!==?|===?)\s*[\w$.?]*\brole\b/;

/**
 * Methods of the signed-in user in the oldest exports, where `User` is imported like an entity
 * (`User.me()`, `User.logout()`). Newer code calls `base44.auth`, which needs no such list.
 */
const AUTH_METHODS = new Set([
  'me', 'login', 'logout', 'loginWithRedirect', 'redirectToLogin', 'updateMyUserData', 'updateMe',
  'isAuthenticated', 'setToken',
]);
/** `something.entities.map(...)` is a list being mapped, not an entity called "map". */
const NOT_ENTITIES = new Set([
  'map', 'filter', 'forEach', 'find', 'findIndex', 'some', 'every', 'reduce', 'length', 'push', 'includes',
  'slice', 'sort', 'join', 'keys', 'values', 'entries', 'concat', 'flat', 'flatMap', 'indexOf', 'toString', 'then',
]);
const GENERIC_MODULES = new Set(['entities', 'integrations', 'functions', 'all', 'index']);
const IGNORED_HOSTS = new Set(['localhost', 'www.w3.org', 'json-schema.org']);

export const CODE_FILE = /\.(?:[cm]?js|jsx|ts|tsx)$/i;
export const isTestFile = (rel) => /\.(?:test|spec)\.[^./]+$/i.test(rel) || /\.d\.ts$/i.test(rel) || /(?:^|\/)__tests__\//.test(rel);
export const isBase44Host = (host) => /(?:^|\.)base44\.(?:com|app)$/.test(host);

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);

/**
 * The number of lines in a text, as `wc -l` counts them, plus one for a last line without a line break.
 *
 * @param {string} text
 * @returns {number}
 */
export function countLines(text) {
  if (text.length === 0) return 0;
  let count = 0;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) count++;
  return text.endsWith('\n') ? count : count + 1;
}

/**
 * Remove comments from JavaScript, TypeScript or JSX, keeping every line break so that line numbers
 * stay the same. Text inside strings is left alone, which is what keeps `'https://…'` in one piece.
 *
 * @param {string} code
 * @returns {string}
 */
export function stripComments(code) {
  const n = code.length;
  const out = [];
  /** One entry per open template literal: -1 while in its text, else the braces open inside `${ }`. */
  const templates = [];
  let last = 0;
  let i = 0;

  while (i < n) {
    const c = code[i];
    const top = templates.length - 1;

    if (top >= 0 && templates[top] === -1) {
      if (c === '\\') i += 2;
      else if (c === '`') { templates.pop(); i++; }
      else if (c === '$' && code[i + 1] === '{') { templates[top] = 0; i += 2; }
      else i++;
      continue;
    }
    if (c === '"' || c === "'") {
      // A quote opens a string only when the string closes on the same line. An apostrophe in JSX
      // text ("Don't") does not, and must not hide the rest of the line.
      const end = closingQuote(code, i);
      i = end === -1 ? i + 1 : end + 1;
      continue;
    }
    if (c === '`') { templates.push(-1); i++; continue; }
    if (top >= 0 && c === '{') { templates[top]++; i++; continue; }
    if (top >= 0 && c === '}') {
      templates[top] = templates[top] === 0 ? -1 : templates[top] - 1;
      i++;
      continue;
    }
    // "//" after a colon is the middle of an address; after a backslash it is inside a regular expression.
    if (c === '/' && code[i + 1] === '/' && code[i - 1] !== ':' && code[i - 1] !== '\\') {
      out.push(code.slice(last, i));
      const end = code.indexOf('\n', i);
      i = last = end === -1 ? n : end;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      out.push(code.slice(last, i));
      const close = code.indexOf('*/', i + 2);
      const end = close === -1 ? n : close + 2;
      out.push(code.slice(i, end).replace(/[^\n]/g, ' '));
      i = last = end;
      continue;
    }
    i++;
  }
  out.push(code.slice(last));
  return out.join('');
}

function closingQuote(code, open) {
  const quote = code[open];
  for (let i = open + 1; i < code.length; i++) {
    const c = code[i];
    if (c === '\n') return -1;
    if (c === '\\') i++;
    else if (c === quote) return i;
  }
  return -1;
}

/** Replace stretches of code with spaces (line breaks stay), so that patterns no longer see them. */
function blank(code, ranges) {
  if (ranges.length === 0) return code;
  const ordered = [...ranges].sort((a, b) => a[0] - b[0]);
  let out = '';
  let last = 0;
  for (const [start, end] of ordered) {
    if (start < last) continue;
    out += code.slice(last, start) + code.slice(start, end).replace(/[^\n]/g, ' ');
    last = end;
  }
  return out + code.slice(last);
}

/**
 * @param {string} code without comments
 * @returns {{module: string, names: {imported: string, local: string}[], start: number, end: number}[]}
 */
function findImports(code) {
  const found = [];
  for (const m of code.matchAll(STATIC_IMPORT)) {
    found.push({ module: m[3], names: importedNames(m[1]), start: m.index, end: m.index + m[0].length });
  }
  for (const m of code.matchAll(BARE_IMPORT)) {
    found.push({ module: m[2], names: [], start: m.index, end: m.index + m[0].length });
  }
  for (const m of code.matchAll(DYNAMIC_IMPORT)) {
    found.push({ module: m[2], names: [], start: m.index, end: m.index + m[0].length });
  }
  return found;
}

/** `Default, { A, B as C }` or `* as All` → what was imported and under which local name. */
function importedNames(clause) {
  const names = [];
  const braces = /\{([^}]*)\}/.exec(clause);
  for (const part of clause.replace(/\{[^}]*\}/, '').split(',')) {
    const text = part.trim();
    const all = /^\*\s*as\s+([\w$]+)$/.exec(text);
    if (all) names.push({ imported: '*', local: all[1] });
    else if (/^[\w$]+$/.test(text)) names.push({ imported: 'default', local: text });
  }
  for (const part of braces ? braces[1].split(',') : []) {
    const named = /^(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part.trim());
    if (named) names.push({ imported: named[1], local: named[2] ?? named[1] });
  }
  return names;
}

/**
 * The names under which a file holds the Base44 client: `base44` always, plus anything created by a
 * function imported from the SDK, imported from the app's client module, or set to `<client>.asServiceRole`.
 * A `createClient` imported from another package (Supabase has one too) does not count.
 */
function clientNames(code, imports) {
  const clients = new Set(['base44']);
  const factories = new Set();
  for (const { module, names } of imports) {
    const real = names.filter((name) => name.imported !== '*');
    if (SDK_PACKAGE.test(module)) for (const name of real) factories.add(name.local);
    if (CLIENT_MODULE.test(module)) for (const name of real) clients.add(name.local);
  }
  const declared = (value) => {
    const pattern = new RegExp(`\\b(?:const|let|var)\\s+(${ID})\\s*=\\s*(?:await\\s+)?${value}`, 'g');
    return [...code.matchAll(pattern)].map((m) => m[1]);
  };
  for (const factory of factories) {
    for (const name of declared(`${escapeRe(factory)}\\s*\\(`)) clients.add(name);
  }
  for (let round = 0; round < 3; round++) {
    const before = clients.size;
    const any = [...clients].map(escapeRe).join('|');
    for (const name of declared(`(?:${any})(?:${DOT}asServiceRole)?\\s*(?:[;,)\\n]|$)`)) clients.add(name);
    if (clients.size === before) break;
  }
  return clients;
}

/**
 * Lines that only hand a part of the SDK on under a name, as `src/api/entities.js` does:
 * `export const Review = base44.entities.Review;`. They are not uses, but they say what the name means
 * in the files that import it.
 */
function findHandOns(code, clients) {
  const any = [...clients].map(escapeRe).join('|');
  const pattern = new RegExp(
    `^[ \\t]*export\\s+(?:const|let|var)\\s+(${ID})\\s*=\\s*(?:${any})(?:${DOT}asServiceRole)?${DOT}` +
      `(?:entities${DOT}(${ID})|entities\\s*\\[\\s*['"]([^'"\\n]+)['"]\\s*\\]|integrations${DOT}(${ID})(?:${DOT}(${ID}))?|functions${DOT}(${ID})|(auth))` +
      `[ \\t]*;?[ \\t]*$`,
    'gm',
  );
  const found = [];
  for (const m of code.matchAll(pattern)) {
    const [, name, entity, quotedEntity, pkg, call, fn, auth] = m;
    let alias = null;
    if (entity || quotedEntity) alias = { kind: 'entity', target: entity ?? quotedEntity };
    else if (pkg && call) alias = { kind: 'integration', target: pkg === 'Core' ? call : `${pkg}.${call}` };
    else if (pkg) alias = { kind: 'package', target: pkg };
    else if (fn && fn !== 'invoke') alias = { kind: 'function', target: fn };
    else if (auth) alias = { kind: 'auth', target: null };
    if (alias) found.push({ name, ...alias, start: m.index, end: m.index + m[0].length });
  }
  return found;
}

/**
 * First reading of a code file: comments removed, imports and client names found. The second reading,
 * `readCode`, needs the hand-on names of every file of the project, so the two are separate.
 *
 * @param {string} source
 */
export function prepare(source) {
  const code = stripComments(source);
  const imports = findImports(code);
  const clients = clientNames(code, imports);
  const handOns = findHandOns(code, clients);
  return { code, imports, clients, handOns };
}

/**
 * What one code file does with the Base44 SDK.
 *
 * @param {ReturnType<typeof prepare>} prepared
 * @param {object} [context]
 * @param {Map<string, {kind: string, target: string|null}>} [context.aliases] hand-on names of the whole project
 * @param {Set<string>} [context.functionNames] backend functions of the project
 * @param {Set<string>|null} [context.entityNames] the known entities, or null when the list is being inferred
 */
export function readCode(prepared, { aliases = new Map(), functionNames = new Set(), entityNames = null } = {}) {
  const { imports, clients, handOns } = prepared;
  const code = blank(prepared.code, [...handOns, ...imports].map((part) => [part.start, part.end]));

  const facts = {
    /** @type {Map<string, {methods: Set<string>, sites: number}>} */
    entities: new Map(),
    auth: new Map(),
    invokes: new Map(),
    integrations: new Map(),
    agents: new Map(),
    connectors: new Map(),
    subscribe: new Map(),
    secrets: new Set(),
    hosts: new Set(),
    base44Hosts: new Map(),
    packages: new Set(),
    serviceRole: /\basServiceRole\b/.test(code),
    adminCheck: ADMIN_CHECK.test(code),
    usesSdk: false,
    sdkVersion: null,
  };

  const all = (pattern) => [...code.matchAll(new RegExp(pattern, 'g'))];
  const acceptable = (name) => (entityNames === null ? !NOT_ENTITIES.has(name) : entityNames.has(name));
  const entity = (name) => {
    if (!facts.entities.has(name)) facts.entities.set(name, { methods: new Set(), sites: 0 });
    return facts.entities.get(name);
  };
  const entityCall = (name, method) => {
    const use = entity(name);
    use.sites += 1;
    if (method) use.methods.add(method);
    if (method === 'subscribe') bump(facts.subscribe, name);
  };

  // ---- entities, reached through the client: base44.entities.Rental.filter(...)
  for (const m of code.matchAll(ENTITY_ACCESS)) {
    const name = m[1] ?? m[3];
    const method = m[4] ?? null;
    const receiver = RECEIVER.exec(code.slice(Math.max(0, m.index - 200), m.index));
    let chain = receiver ? receiver[1].split(/\s*\??\.\s*/) : [];
    const viaRole = chain.at(-1) === 'asServiceRole';
    if (viaRole) chain = chain.slice(0, -1);
    if (viaRole || (chain.length > 0 && clients.has(chain.at(-1)))) {
      facts.usesSdk = true;
    } else if (!method || !acceptable(name) || (entityNames === null && !/^[A-Z]/.test(name))) {
      // Some other object with an "entities" property. A helper that receives the client under another
      // name still counts, as long as it calls a method on something that looks like an entity.
      continue;
    }
    entityCall(name, method);
  }

  // ---- the rest of the client: auth, functions, integrations, agents, connectors
  const any = [...clients].map(escapeRe).join('|');
  const client = `${WORD_START}(?:${any})(?:${DOT}asServiceRole)?${DOT}`;
  const seen = (matches) => {
    if (matches.length > 0) facts.usesSdk = true;
    return matches;
  };
  for (const m of seen(all(`${client}auth${DOT}(${ID})\\s*\\(`))) bump(facts.auth, m[1]);
  for (const m of seen(all(`${client}functions${DOT}invoke\\s*\\(\\s*(['"\`])([^'"\`\\n]+)\\1`))) bump(facts.invokes, m[2]);
  for (const m of seen(all(`${client}functions${DOT}(${ID})\\s*\\(`))) if (m[1] !== 'invoke') bump(facts.invokes, m[1]);
  for (const m of seen(all(`${client}integrations${DOT}(${ID})${DOT}(${ID})\\s*\\(`))) {
    bump(facts.integrations, m[1] === 'Core' ? m[2] : `${m[1]}.${m[2]}`);
  }
  for (const m of seen(all(`${client}agents${DOT}(${ID})\\s*\\(`))) bump(facts.agents, m[1]);
  for (const m of seen(all(`${client}connectors${DOT}(${ID})\\s*\\(`))) bump(facts.connectors, m[1]);

  // ---- the older style: names imported from the app's entities, integrations and functions modules
  for (const { module, names } of imports) {
    if (SDK_PACKAGE.test(module)) continue;
    const segments = module.replace(MODULE_EXTENSION, '').split('/');
    const last = segments[segments.length - 1];
    const about = ['entities', 'integrations', 'functions'].find((kind) => segments.includes(kind));
    if (!about) continue;

    for (const { imported, local } of names) {
      const name = escapeRe(local);
      const calls = () => all(`${FREE_NAME}${name}${DOT}(${ID})\\s*\\(`);
      const mentions = () => all(`${FREE_NAME}${name}(?![\\w$])`).length;

      if (about === 'entities' && imported === '*') {
        // import * as entities from '@/api/entities'; entities.Review.filter(...)
        for (const m of all(`${FREE_NAME}${name}${DOT}(${ID})(?:${DOT}(${ID})\\s*\\()?`)) {
          const alias = aliases.get(m[1]);
          if (alias?.kind === 'auth') {
            if (m[2]) bump(facts.auth, m[2]);
          } else {
            const target = alias?.kind === 'entity' ? alias.target : m[1];
            if (acceptable(target)) entityCall(target, m[2] ?? null);
          }
        }
        continue;
      }
      if (imported === '*') continue;
      const original = imported !== 'default' ? imported : GENERIC_MODULES.has(last) ? local : last;
      const alias = aliases.get(original);

      if (about === 'entities') {
        if (alias?.kind === 'auth') {
          for (const m of calls()) bump(facts.auth, m[1]);
          continue;
        }
        const target = alias?.kind === 'entity' ? alias.target : original;
        if (!acceptable(target)) continue;
        // Without a hand-on line to say otherwise, an imported "User" is the signed-in user for the
        // sign-in methods and the User entity for everything else.
        const mixed = target === 'User' && alias?.kind !== 'entity';
        if (!mixed) entity(target);
        for (const m of calls()) {
          if (mixed && AUTH_METHODS.has(m[1])) bump(facts.auth, m[1]);
          else entityCall(target, m[1]);
        }
      } else if (about === 'integrations') {
        const pathPackage = GENERIC_MODULES.has(last) ? null : last;
        if (alias?.kind === 'package' || (!alias && pathPackage === null && original === 'Core')) {
          const pkg = alias?.target ?? original;
          for (const m of calls()) bump(facts.integrations, pkg === 'Core' ? m[1] : `${pkg}.${m[1]}`);
          continue;
        }
        let target = original;
        if (alias?.kind === 'integration') target = alias.target;
        else if (pathPackage && pathPackage !== 'Core') target = `${pathPackage}.${original}`;
        const count = mentions();
        if (count > 0) bump(facts.integrations, target, count);
      } else {
        const target = alias?.kind === 'function' ? alias.target : functionNames.has(original) ? original : null;
        const count = target ? mentions() : 0;
        if (count > 0) bump(facts.invokes, target, count);
      }
    }
  }

  // ---- secrets
  for (const m of all(`\\bDeno${DOT}env${DOT}get\\s*\\(\\s*(['"\`])([A-Za-z_]\\w*)\\1`)) facts.secrets.add(m[2]);
  for (const m of all(`\\bsecrets${DOT}get\\s*\\(\\s*(['"\`])([A-Za-z_]\\w*)\\1`)) facts.secrets.add(m[2]);
  for (const m of all(`\\bprocess${DOT}env${DOT}([A-Z][A-Z0-9_]*)\\b`)) facts.secrets.add(m[1]);
  for (const m of all(`\\bprocess${DOT}env\\s*\\[\\s*(['"\`])([A-Za-z_]\\w*)\\1\\s*\\]`)) facts.secrets.add(m[2]);

  // ---- addresses written into the code (imports are blanked, so an imported URL is a package, not a host)
  for (const host of findHosts(code)) {
    if (isBase44Host(host)) bump(facts.base44Hosts, host);
    else facts.hosts.add(host);
  }

  // ---- packages, and the SDK itself
  for (const { module } of imports) {
    if (SDK_PACKAGE.test(module)) {
      facts.usesSdk = true;
      facts.sdkVersion ??= /@base44\/sdk@([^/'"\s]+)/.exec(module)?.[1] ?? null;
    } else if (CLIENT_MODULE.test(module)) {
      facts.usesSdk = true;
    } else if (!/^(?:\.|\/|@\/|~\/|node:)/.test(module)) {
      facts.packages.add(module);
    }
  }

  return facts;
}

/**
 * The host of every web address in a text. A part filled in at run time becomes `*`
 * (`https://${shop}.example.org` → `*.example.org`); an address that is all variable is left out.
 *
 * @param {string} text
 * @returns {string[]} one entry per address, in order
 */
export function findHosts(text) {
  const hosts = [];
  for (const m of text.matchAll(/https?:\/\//g)) {
    let host = '';
    let i = m.index + m[0].length;
    while (i < text.length) {
      const c = text[i];
      if (/[A-Za-z0-9.-]/.test(c)) {
        host += c;
        i++;
      } else if (c === '$' && text[i + 1] === '{') {
        const close = text.indexOf('}', i);
        if (close === -1) break;
        host += '*';
        i = close + 1;
      } else {
        break;
      }
    }
    host = host.replace(/\.+$/, '').toLowerCase();
    if (/\.[a-z]{2,}$/.test(host) && !IGNORED_HOSTS.has(host)) hosts.push(host);
  }
  return hosts;
}

/** Add up the facts of several files, for a function that is spread over more than one. */
export function mergeFacts(list) {
  const merged = {
    entities: new Map(),
    auth: new Map(),
    invokes: new Map(),
    integrations: new Map(),
    agents: new Map(),
    connectors: new Map(),
    subscribe: new Map(),
    secrets: new Set(),
    hosts: new Set(),
    base44Hosts: new Map(),
    packages: new Set(),
    serviceRole: false,
    adminCheck: false,
    usesSdk: false,
    sdkVersion: null,
  };
  for (const facts of list) {
    for (const [name, use] of facts.entities) {
      const into = merged.entities.get(name) ?? { methods: new Set(), sites: 0 };
      for (const method of use.methods) into.methods.add(method);
      into.sites += use.sites;
      merged.entities.set(name, into);
    }
    for (const key of ['auth', 'invokes', 'integrations', 'agents', 'connectors', 'subscribe', 'base44Hosts']) {
      for (const [name, count] of facts[key]) bump(merged[key], name, count);
    }
    for (const key of ['secrets', 'hosts', 'packages']) for (const value of facts[key]) merged[key].add(value);
    merged.serviceRole ||= facts.serviceRole;
    merged.adminCheck ||= facts.adminCheck;
    merged.usesSdk ||= facts.usesSdk;
    merged.sdkVersion ??= facts.sdkVersion;
  }
  return merged;
}

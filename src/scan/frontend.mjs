import { baseName } from './entities.mjs';

/** A page is a code file directly inside `src/pages` (older exports: `pages` at the top). */
const PAGE = /^(?:src\/)?pages\/[^/]+\.(?:jsx?|tsx?)$/i;
/** A component is a code file anywhere under `src/components` (older exports: `components` at the top). */
const COMPONENT = /^(?:src\/)?components\/.+\.(?:jsx?|tsx?)$/i;

/** Whether a code file is part of what runs in the browser. */
export const isFrontendFile = (rel) =>
  /^src\//i.test(rel) || /^(?:pages|components)\//i.test(rel) || /^layout\.(?:jsx?|tsx?)$/i.test(rel);

const sorted = (values) => [...values].sort();
const touchesSdk = (facts) =>
  facts.entities.size + facts.auth.size + facts.invokes.size + facts.integrations.size + facts.agents.size + facts.connectors.size > 0;

/**
 * Describe the frontend: its pages, its components, and every part of the SDK it calls.
 *
 * @param {{rel: string, lines: number, facts: object}[]} files the frontend's code files, in path order
 */
export function readFrontend(files) {
  const pages = [];
  const components = { count: 0, lines: 0, using_sdk: [] };
  const sdk = {
    entities: new Set(),
    methods: new Set(),
    auth: new Set(),
    functions_invoked: new Set(),
    integrations: new Set(),
    subscribe: new Set(),
    agents: new Set(),
    connectors: new Set(),
  };

  for (const { rel, lines, facts } of files) {
    const name = baseName(rel);
    // index.jsx in the pages folder is the router of older exports, not a page.
    if (PAGE.test(rel) && !/^index$/i.test(name)) {
      pages.push({
        name,
        file: rel,
        lines,
        entities: sorted(facts.entities.keys()),
        admin: facts.adminCheck || /^Admin(?![a-z])/.test(name),
      });
    } else if (COMPONENT.test(rel)) {
      components.count += 1;
      components.lines += lines;
      if (touchesSdk(facts)) components.using_sdk.push({ name, file: rel, lines });
    }

    for (const [entity, use] of facts.entities) {
      sdk.entities.add(entity);
      for (const method of use.methods) sdk.methods.add(method);
    }
    for (const method of facts.auth.keys()) sdk.auth.add(method);
    for (const fn of facts.invokes.keys()) sdk.functions_invoked.add(fn);
    for (const integration of facts.integrations.keys()) sdk.integrations.add(integration);
    for (const entity of facts.subscribe.keys()) sdk.subscribe.add(entity);
    for (const method of facts.agents.keys()) sdk.agents.add(method);
    for (const method of facts.connectors.keys()) sdk.connectors.add(method);
  }

  return {
    pages,
    components,
    sdk: Object.fromEntries(Object.entries(sdk).map(([key, values]) => [key, sorted(values)])),
  };
}

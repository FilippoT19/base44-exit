import { readFileSync } from 'node:fs';

import { FUNCTION_NAME } from '../core/config.mjs';

const TEMPLATE = new URL('../templates/door.entry.ts.tmpl', import.meta.url);

/** The version of the request and answer shapes the door speaks. */
export const DOOR_CONTRACT = 'base44-exit/1';
/** The name of the secret, in the Base44 app, that holds the door's key. */
export const DOOR_SECRET = 'MIGRATION_API_KEY';
/** The door refuses to work with a key shorter than this. */
export const SHORTEST_DOOR_KEY = 24;

/**
 * The text of the export function ("the door") for a Base44 app: plain JavaScript in a `.ts` file,
 * with one import, the Base44 SDK. The same input always gives the same text.
 *
 * @param {object} options
 * @param {string[]} options.entities the entities the door may read; nothing else can be asked of it
 * @param {boolean} [options.redact] replace the values of secret-looking fields with "[redacted]"
 * @param {string} [options.functionName] the name the function has in the app
 * @param {string} options.version the version of base44-exit that writes the file
 * @returns {string}
 */
export function renderDoor({ entities, redact = true, functionName = 'exportEntities', version } = {}) {
  if (!Array.isArray(entities) || entities.length === 0 || entities.some((name) => typeof name !== 'string' || name.trim() === '')) {
    throw new TypeError('renderDoor needs the names of the entities to serve: a list of texts with at least one in it.');
  }
  if (typeof version !== 'string' || version === '') {
    throw new TypeError('renderDoor needs the version of base44-exit that writes the file.');
  }
  if (typeof functionName !== 'string' || !FUNCTION_NAME.test(functionName)) {
    throw new TypeError(`"${functionName}" cannot be the name of a function: use letters, digits, - and _, starting with a letter.`);
  }

  const values = {
    // JSON is also valid JavaScript, so a name can hold any character without becoming code.
    ENTITIES: JSON.stringify(entities, null, 2),
    REDACT: redact === false ? 'false' : 'true',
    FUNCTION: functionName,
    VERSION: version,
  };
  return readFileSync(TEMPLATE, 'utf8').replace(/__([A-Z]+)__/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole));
}

import { ENV } from '../core/config.mjs';
import { Failure } from '../core/errors.mjs';
import { canBeSent, placeOf, remoteText, request } from '../core/http.mjs';
import { DOOR_CONTRACT, DOOR_SECRET, SHORTEST_DOOR_KEY } from './doorfile.mjs';

/** A page that fails with one of these is asked again at half the size: the door had too much to do. */
const TOO_MUCH = new Set([500, 502, 504]);
const fail = (message, hint, extra) => Object.assign(new Failure(message, { hint }), extra);

/** "A", "A and B", "A, B and C". */
const inWords = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** What the answer holds when it is JSON, else null. */
function read(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Did the door itself write this answer, or something in front of it? */
const fromDoor = (outcome) => typeof read(outcome.text ?? '')?.contract === 'string';

/**
 * Talks to the export function ("the door") that `base44-exit door` writes for a Base44 app.
 * Every request is a POST with the key in the `x-api-key` header; nothing here can change the app.
 *
 * Failures say in plain words what to check. They carry `status` and a `code`: `unauthorized`,
 * `not_found`, `not_a_door`, `contract`, `redirect`, `door_not_configured`, `unknown_entity`,
 * `door_error`, or the codes of `request`.
 *
 * @param {object} options
 * @param {string} options.url the address of the function
 * @param {string} options.key the value of the app's secret MIGRATION_API_KEY
 * @param {typeof fetch} [options.fetch]
 * @param {(ms: number) => Promise<unknown>} [options.sleep]
 * @param {number} [options.retries]
 * @param {number} [options.timeoutMs] a function may run for minutes, so two minutes unless told otherwise
 * @param {(event: {type: 'smaller-pages', entity: string, limit: number}) => void} [options.onEvent]
 */
export function createDoorClient({ url, key, fetch, sleep, retries, timeoutMs = 120_000, onEvent = () => {} }) {
  const place = placeOf(url);
  /** entity → the page size that worked after a larger one failed */
  const reduced = new Map();

  const notADoor = (status, sentence) => fail(sentence, 'The address of the door is the address of your app, then /functions/ and the name of the function ' +
    '(exportEntities unless you chose another). Write the function with "base44-exit door" if the app does not have it yet.', { status, code: 'not_a_door' });

  /** What an answer that is not the door's data means, in words. */
  function explain(res, body, entity) {
    const { status } = res;
    const error = typeof body?.error === 'string' ? body.error : '';

    if (status >= 300 && status < 400) {
      const location = res.headers.get('location');
      let target = 'another address';
      try {
        if (location) target = placeOf(new URL(location, url));
      } catch {
        // a Location header that is no address
      }
      return fail(`${place} sends callers on to ${target}.`, 'The door answers at its own address and sends nobody on. If the other address is a ' +
        'sign-in page, the app is not published, or its functions cannot be called from outside.', { status, code: 'redirect' });
    }
    if (status === 401) {
      return fail('The door did not accept the key.', `${ENV.doorKey} must be exactly the value of the secret ${DOOR_SECRET} in the Base44 app: ` +
        'the whole value, with no quotes and no spaces around it.', { status, code: 'unauthorized' });
    }
    if (status === 403) {
      return fail('Base44 refused the request before it reached the door (403).',
        'Check that the app is published and that its functions can be called from outside.', { status, code: 'forbidden' });
    }
    if (status === 404) {
      return fail(`No function answered at ${place}.`, 'Check the address: it is the address of your app, then /functions/ and the name of the ' +
        'function (exportEntities unless you chose another). The function must be saved in the app, and the app published.', { status, code: 'not_found' });
    }
    if (status === 503 && error === 'door_not_configured') {
      return fail('The door is there, but it is switched off.', `Add a secret named ${DOOR_SECRET} to the Base44 app, ${SHORTEST_DOOR_KEY} characters ` +
        `or longer, with the value of ${ENV.doorKey}.`, { status, code: error });
    }
    if (status === 400 && error === 'unknown_entity') {
      const served = Array.isArray(body.entities) ? body.entities.map((name) => remoteText(name, 80)).filter((name) => name !== '') : [];
      return fail(`The door does not serve ${entity}.`, `${served.length > 0 ? `It serves ${inWords(served)}. ` : ''}Write the door again with ` +
        `"base44-exit door" so that it lists ${entity}, then replace the function in the app.`, { status, code: error, entities: served });
    }
    if (status === 500 && error === 'door_error') {
      const said = remoteText(body.message);
      const what = entity === undefined ? 'The door failed' : `The door could not read ${entity}`;
      return fail(said === '' ? `${what}.` : `${what}: ${said}`, 'That is what Base44 answered inside the app. If it names an entity the app ' +
        'does not have, write the door again without it (base44-exit door --entities …).', { status, code: error });
    }
    return fail(`The door answered ${status}.`, 'Run the command again. If it stays that way, open the function in Base44 and check that it is ' +
      'the one base44-exit wrote.', { status, code: 'door' });
  }

  /**
   * Send one request and return the door's answer. `heavy` marks a page request: there, an answer
   * that says the door had too much to do is not tried again as it is (the caller asks for less).
   */
  async function call(body, { entity, heavy = false } = {}) {
    if (!canBeSent(key)) {
      throw fail(`${ENV.doorKey} is empty, or holds a character that cannot be sent: a line break, a tab or a letter with an accent.`,
        `The key is what follows ${ENV.doorKey}= in your .env file: one line of letters, digits and punctuation.`, { code: 'key' });
    }
    const res = await request(url, {
      method: 'POST',
      headers: { 'x-api-key': key, accept: 'application/json' },
      body,
      fetch,
      sleep,
      retries,
      timeoutMs,
      // What the door itself answered is final. What stood in front of it may pass.
      retryOn: (outcome) => {
        if (outcome.error !== undefined) return !heavy || outcome.error === 'network';
        if (fromDoor(outcome)) return false;
        return outcome.status === 429 || outcome.status === 503 || (!heavy && TOO_MUCH.has(outcome.status));
      },
    });

    const answer = read(res.text);
    if (res.status !== 200) throw explain(res, answer, entity);
    if (answer === null) {
      const page = /^\s*<(?:!doctype|html)\b/i.test(res.text) || /html/i.test(res.headers.get('content-type') ?? '');
      throw notADoor(200, page ? `${place} answered with a web page instead of data.` : `${place} answered with something that is not the answer of the export function.`);
    }
    if (answer.contract === DOOR_CONTRACT) return answer;
    if (typeof answer.contract === 'string' && /^base44-exit\/\d+$/.test(answer.contract)) {
      throw fail(`The door at ${place} speaks ${answer.contract}, and this base44-exit speaks ${DOOR_CONTRACT}.`,
        'Write the door again with this version (base44-exit door) and replace the function in the app, or use the version of base44-exit that wrote it.',
        { status: 200, code: 'contract' });
    }
    throw notADoor(200, `${place} answered, but not the way the export function does.`);
  }

  const wrongShape = () => notADoor(200, `${place} answered, but not the way the export function does.`);
  const names = (list) => (Array.isArray(list) ? list.filter((name) => typeof name === 'string') : []);

  return {
    kind: 'door',

    /** What the door serves and what it can do. */
    async describe() {
      const answer = await call({});
      if (!Array.isArray(answer.entities) || answer.entities.some((name) => typeof name !== 'string' || name === '')) throw wrongShape();
      return {
        entities: [...answer.entities],
        capabilities: { count: answer.capabilities?.count === true, cursor: answer.capabilities?.cursor === true, skip: true },
        redacts: answer.redacts === true,
      };
    },

    /** One page by position, oldest change first. It may hold fewer records than asked for. */
    async page(entity, { skip = 0, limit, updatedSince } = {}) {
      let size = Math.min(limit, reduced.get(entity) ?? limit);
      for (;;) {
        try {
          const answer = await call({ entity, limit: size, skip, updated_since: updatedSince }, { entity, heavy: true });
          if (!Array.isArray(answer.items)) throw wrongShape();
          return { items: answer.items, redacted: names(answer.redacted) };
        } catch (err) {
          const tooMuch = err instanceof Failure && (TOO_MUCH.has(err.status) || err.code === 'timeout');
          if (!tooMuch || size <= 1) throw err;
        }
        size = Math.floor(size / 2);
        reduced.set(entity, size);
        onEvent({ type: 'smaller-pages', entity, limit: size });
      }
    },

    /** One page by cursor. `cursor: null` asks for the first one. */
    async cursorPage(entity, { cursor = null, limit, updatedSince } = {}) {
      const answer = await call({ entity, limit, cursor, updated_since: updatedSince }, { entity });
      if (!Array.isArray(answer.items)) throw wrongShape();
      const more = answer.has_more === true && typeof answer.next_cursor === 'string' && answer.next_cursor !== '';
      return { items: answer.items, next_cursor: more ? answer.next_cursor : null, has_more: more, redacted: names(answer.redacted) };
    },

    /** How many records the entity has, or null when the door gave no number. */
    async count(entity, { updatedSince } = {}) {
      const answer = await call({ entity, count: true, updated_since: updatedSince }, { entity });
      return Number.isInteger(answer.count) && answer.count >= 0 ? answer.count : null;
    },
  };
}

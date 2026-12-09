import { DEFAULT_API_URL, ENV } from '../core/config.mjs';
import { Failure } from '../core/errors.mjs';
import { canBeSent, createPacer, placeOf, remoteText, request } from '../core/http.mjs';

/** Base44 allows about 70 requests a minute. This stays under it. */
const REQUESTS_A_MINUTE = 60;
/** The most records Base44 gives in one answer. */
const MOST_RECORDS = 5000;
const MOST_USERS = 10_000;
/** Users are served by an endpoint of their own, in pages by position. */
const USER = 'User';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message, hint, extra) => Object.assign(new Failure(message, { hint }), extra);

/**
 * Reads a Base44 app through Base44's own Apps API, with a personal access token. A read-only
 * token is enough, and every request is a GET.
 *
 * The token reads what its owner may read: where an entity has read rules, some records can be
 * missing. The door (see `createDoorClient`) has no such limit.
 *
 * Failures carry `status` and a `code`: `unauthorized`, `forbidden`, `not_found`, `refused`,
 * `shape`, `api`, or the codes of `request`.
 *
 * @param {object} options
 * @param {string} [options.baseUrl]
 * @param {string} options.token a personal access token
 * @param {string} options.appId
 * @param {typeof fetch} [options.fetch]
 * @param {(ms: number) => Promise<unknown>} [options.sleep]
 * @param {() => Promise<void>} [options.pacer] awaited before every request; sixty a minute unless given
 * @param {number} [options.retries]
 * @param {number} [options.timeoutMs]
 */
export function createApiClient({ baseUrl = DEFAULT_API_URL, token, appId, fetch, sleep, pacer, retries, timeoutMs }) {
  const pace = pacer ?? createPacer(REQUESTS_A_MINUTE, { sleep });
  const root = `${String(baseUrl).replace(/\/+$/, '')}/api/apps/${encodeURIComponent(appId)}`;

  const unknownShape = (status, what) => fail(`Base44 answered the request for ${what} in a shape base44-exit does not know.`,
    'The Apps API may have changed. Look for a newer version of base44-exit, or copy the data through the door instead (base44-exit door).',
    { status, code: 'shape' });

  /** What an answer other than 200 means, in words. `entity` is undefined for the entity list. */
  function explain(res, entity) {
    const { status } = res;
    const what = entity ?? 'the entity list';
    let detail = '';
    try {
      detail = remoteText(JSON.parse(res.text)?.detail);
    } catch {
      // not JSON: there is nothing to quote
    }

    if (status === 401) {
      return fail('Base44 did not accept the access token.', `${ENV.token} must hold a personal access token of an account that can open this app. ` +
        'A read-only token is enough. If it is an old one, make a new one in Base44.', { status, code: 'unauthorized' });
    }
    if (status === 403) {
      return fail(`Base44 does not let this access token read ${what}.`, "Use a token of the app's owner or of an admin, or copy the data " +
        'through the door instead (base44-exit door).', { status, code: 'forbidden' });
    }
    if (status === 404) {
      const hint = `Check --app-id, ${ENV.appId} or "app.id" in the config file${entity === undefined ? '' : ', and the name of the entity'}.`;
      return entity === undefined || /\bapp\b/i.test(detail)
        ? fail(`Base44 knows no app with the id ${appId}.`, hint, { status, code: 'not_found' })
        : fail(`Base44 has no entity called ${entity} in the app ${appId}.`, hint, { status, code: 'not_found' });
    }
    if (status === 400 || status === 422) {
      return fail(`Base44 did not accept the request for ${what} (${status})${detail === '' ? '.' : `: ${detail}`}`,
        'This is most likely a fault in base44-exit. The door reads the same data another way (base44-exit door).', { status, code: 'refused' });
    }
    return fail(`Base44 answered ${status} to the request for ${what}.`, 'Run the command again. If it stays that way, copy the data through the ' +
      'door instead (base44-exit door).', { status, code: 'api' });
  }

  /** One GET under the app's address. Returns what the JSON answer holds. */
  async function get(pathname, params, entity) {
    if (!canBeSent(token)) {
      throw fail(`${ENV.token} is empty, or holds a character that cannot be sent: a line break, a tab or a letter with an accent.`,
        `The token is what follows ${ENV.token}= in your .env file: one line, exactly as Base44 showed it.`, { code: 'token' });
    }
    const url = new URL(`${root}${pathname}`);
    for (const [name, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
    }
    const res = await request(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      fetch,
      sleep,
      pacer: pace,
      retries,
      timeoutMs,
    });
    if (res.status !== 200) throw explain(res, entity);
    try {
      return JSON.parse(res.text);
    } catch {
      if (!/^\s*<(?:!doctype|html)\b/i.test(res.text)) throw unknownShape(200, entity ?? 'the entity list');
      throw fail(`${placeOf(url)} answered with a web page instead of data.`,
        `Base44's Apps API is at ${DEFAULT_API_URL}. Leave ${ENV.apiUrl} unset unless you know of another address.`, { status: 200, code: 'not_the_api' });
    }
  }

  /** Only records changed after a moment, as the `q` parameter. */
  const changedAfter = (updatedSince) => (updatedSince ? JSON.stringify({ updated_date: { $gt: updatedSince } }) : undefined);
  const at = (entity, rest = '') => `/entities/${encodeURIComponent(entity)}${rest}`;

  async function userPage({ skip, limit, updatedSince, fields }) {
    const list = await get(at(USER), { limit: Math.min(limit, MOST_USERS), skip, sort: 'updated_date', fields, q: changedAfter(updatedSince) }, USER);
    if (!Array.isArray(list)) throw unknownShape(200, USER);
    return list;
  }

  return {
    kind: 'api',

    /** The entities of the app with their schemas. `User` is always among the entities. */
    async describe() {
      const answer = await get('/entity-schemas', {});
      if (!isObject(answer) || !Array.isArray(answer.schemas)) throw unknownShape(200, 'the entity list');
      const schemas = {};
      for (const item of answer.schemas) {
        if (!isObject(item) || typeof item.entity_name !== 'string' || item.entity_name === '') continue;
        schemas[item.entity_name] = isObject(item.entity_schema) ? item.entity_schema : {};
      }
      const entities = Object.keys(schemas);
      if (!entities.includes(USER)) entities.push(USER);
      return { entities, schemas, capabilities: { count: true, cursor: true, skip: false } };
    },

    /** One page by position. The Apps API has these for users only. */
    async page(entity, { skip = 0, limit, updatedSince } = {}) {
      if (entity !== USER) throw fail(`The Apps API gives ${entity} in pages by cursor, not by position.`, null, { code: 'paging' });
      return { items: await userPage({ skip, limit, updatedSince }) };
    },

    /** One page by cursor, oldest change first. `cursor: null` asks for the first one. Not for users. */
    async cursorPage(entity, { cursor = null, limit, updatedSince } = {}) {
      if (entity === USER) throw fail('The Apps API gives users in pages by position, not by cursor.', null, { code: 'paging' });
      const answer = await get(at(entity, '/v2/list'), {
        limit: Math.min(limit, MOST_RECORDS),
        sort: 'updated_date',
        cursor: cursor === '' ? null : cursor,
        q: changedAfter(updatedSince),
      }, entity);
      if (!isObject(answer) || !Array.isArray(answer.items)) throw unknownShape(200, entity);
      const more = answer.has_more === true && typeof answer.next_cursor === 'string' && answer.next_cursor !== '';
      return { items: answer.items, next_cursor: more ? answer.next_cursor : null, has_more: more };
    },

    /** How many records the token can see, or null when Base44 gave no number. Users are counted by reading their ids. */
    async count(entity, { updatedSince } = {}) {
      if (entity !== USER) {
        const answer = await get(at(entity, '/count'), { q: changedAfter(updatedSince) }, entity);
        return isObject(answer) && Number.isInteger(answer.count) && answer.count >= 0 ? answer.count : null;
      }
      let total = 0;
      let firstOfLast;
      for (;;) {
        const ids = await userPage({ skip: total, limit: MOST_USERS, updatedSince, fields: 'id' });
        if (ids.length === 0) return total;
        // The same page twice means the position is being ignored: no count is better than a wrong one.
        if (ids[0]?.id !== undefined && ids[0].id === firstOfLast) return null;
        firstOfLast = ids[0]?.id;
        total += ids.length;
      }
    },
  };
}

// A local stand-in for Base44, for the tests and for `base44-exit demo`. It listens on 127.0.0.1 only
// and holds a made-up app in memory. It is not a Base44 emulator: it covers what base44-exit reads
// (the export function, the Apps API and the file hosts) and nothing else.

import http from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseJsonc } from '../../src/core/jsonc.mjs';
import { loadDoor } from './load-door.mjs';
import { createFakeSdk } from './sdk.mjs';
import { SAMPLE, seedSample } from './seed.mjs';
import { createStore } from './store.mjs';

/** The folder of the sample app this stand-in serves. */
export const SAMPLE_APP_DIR = fileURLToPath(new URL('../sample-app/', import.meta.url));

const FILE_HOSTS = ['base44.app', 'media.base44.com', 'storage.base44.com'];
const APP_HOST = `${SAMPLE.slug}.base44.app`;
const HTML = 'text/html; charset=utf-8';
const APP_PAGE = '<!doctype html><html><head><title>Pedal &amp; Co.</title></head><body><div id="root"></div></body></html>';
const NOT_FOUND_PAGE = '<!doctype html><html><head><title>Page not found</title></head><body><h1>404</h1><p>This page does not exist.</p></body></html>';

/** The sample app's entity files, parsed: entity name → schema, with its "rls" when it has one. */
export function readSampleSchemas(dir = SAMPLE_APP_DIR) {
  const folder = path.join(dir, 'base44', 'entities');
  const schemas = {};
  for (const file of readdirSync(folder).sort()) {
    if (file.startsWith('_') || !/\.jsonc?$/.test(file)) continue;
    const schema = parseJsonc(readFileSync(path.join(folder, file), 'utf8'), { file });
    schemas[schema.name ?? file.replace(/\.jsonc?$/, '')] = schema;
  }
  return schemas;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendBytes(res, status, type, bytes, headers = {}) {
  res.writeHead(status, { 'content-type': type, 'content-length': String(bytes.length), ...headers });
  res.end(bytes);
}

const sendText = (res, status, type, text) => sendBytes(res, status, type, Buffer.from(text));
const sendJson = (res, status, value, headers) => sendBytes(res, status, 'application/json', Buffer.from(JSON.stringify(value)), headers);

/** Node's request headers as web Headers, without the ones that describe the connection. */
function webHeaders(nodeHeaders) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(nodeHeaders)) {
    if (['connection', 'content-length', 'transfer-encoding', 'keep-alive'].includes(name)) continue;
    for (const item of [].concat(value)) headers.append(name, item);
  }
  return headers;
}

/**
 * Starts the stand-in on a free port.
 *
 * @param {object} [options]
 * @param {Date} [options.now]      the moment the sample data is generated for
 * @param {number} [options.port]   0 picks a free port
 * @param {string} [options.token]  the access token the Apps API accepts
 * @param {number} [options.seed]   another seed gives other ids and file names
 */
export async function startMockBase44({ now = new Date(), port = 0, token = 'test-token', seed } = {}) {
  const { records, files } = seedSample({ now, seed });
  const store = createStore(records);
  const schemas = readSampleSchemas();
  const rules = Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, schema.rls]));
  const owner = store.list('User').find((user) => user.email === SAMPLE.ownerEmail);

  // The Apps API reads as the person the access token belongs to, with the read rules applied.
  const api = createFakeSdk(store, { applyRules: true, user: owner, rules }).createClientFromRequest(null);
  // A backend function called with a key has no signed-in user: unless it uses the service role,
  // it sees only what the rules allow to nobody in particular.
  const functionSdk = createFakeSdk(store, { applyRules: true, user: null, rules });

  const doors = new Map();
  const requests = [];
  const listeners = new Set();
  const sockets = new Set();
  let failures = { left: 0, status: 500, headers: {} };
  let origin = '';

  async function callFunction(name, req, body, res) {
    const door = doors.get(name);
    if (!door) return sendText(res, 404, HTML, NOT_FOUND_PAGE);
    try {
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      const response = await door(new Request(`${origin}${req.url}`, {
        method: req.method,
        headers: webHeaders(req.headers),
        body: hasBody ? body : undefined,
      }));
      const bytes = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, { ...Object.fromEntries(response.headers), 'content-length': String(bytes.length) });
      return res.end(bytes);
    } catch (error) {
      return sendJson(res, 500, { error: 'The function crashed.', message: String(error?.message ?? error) });
    }
  }

  async function appsApi(parts, url, req, res) {
    if (req.headers.authorization !== `Bearer ${token}`) {
      return sendJson(res, 401, { detail: 'The access token is missing or not valid.' });
    }
    const [appId, ...rest] = parts;
    if (appId !== SAMPLE.appId) return sendJson(res, 404, { detail: 'App not found.' });
    if (req.method !== 'GET') return sendJson(res, 405, { detail: 'The stand-in only answers reads.' });

    if (rest.length === 1 && rest[0] === 'entity-schemas') {
      const list = Object.entries(schemas).map(([entity_name, entity_schema]) => ({ entity_name, entity_schema }));
      return sendJson(res, 200, { schemas: list });
    }
    if (rest[0] !== 'entities' || rest.length < 2) return sendJson(res, 404, { detail: 'Not found.' });

    const entity = rest[1];
    const tail = rest.slice(2).join('/');
    if (!store.has(entity)) return sendJson(res, 404, { detail: `Entity ${entity} not found.` });

    const params = url.searchParams;
    let query = {};
    if (params.has('q')) {
      try {
        query = JSON.parse(params.get('q'));
      } catch {
        return sendJson(res, 400, { detail: 'The q parameter is not valid JSON.' });
      }
    }
    const limit = params.get('limit') ?? undefined;
    const sort = params.get('sort') ?? undefined;
    const fields = params.get('fields') ?? undefined;

    try {
      if (entity === 'User') {
        // Users have an endpoint of their own, with skip paging. The general ones do not serve them.
        if (tail !== '') return sendJson(res, 404, { detail: 'Not found.' });
        return sendJson(res, 200, await api.entities.User.filter(query, sort, limit, params.get('skip') ?? 0, fields));
      }
      if (tail === 'v2/list') {
        return sendJson(res, 200, await api.entities[entity].filter(query, { cursor: params.get('cursor'), limit, sort, fields }));
      }
      if (tail === 'count') {
        return sendJson(res, 200, { count: await api.entities[entity].count(query) });
      }
    } catch (error) {
      return sendJson(res, 400, { detail: String(error?.message ?? error) });
    }
    return sendJson(res, 404, { detail: 'Not found.' });
  }

  function fileHost(host, url, res) {
    if (host === APP_HOST) return sendText(res, 200, HTML, APP_PAGE);
    const rest = url.pathname.slice(`/__host/${host}`.length);
    const file = files.get(`https://${host}${rest}${url.search}`);
    if (!file || file.status === 404) return sendText(res, 404, HTML, NOT_FOUND_PAGE);
    if (file.bytes === null) {
      // Too large to keep in memory: the size is announced, a little arrives and the rest never does.
      res.writeHead(file.status, { 'content-type': file.contentType, 'content-length': String(file.declaredLength) });
      res.write(Buffer.alloc(1024));
      setTimeout(() => res.destroy(), 5000).unref();
      return undefined;
    }
    return sendBytes(res, file.status, file.contentType, file.bytes);
  }

  async function handle(req, res) {
    const url = new URL(req.url, origin);
    const body = await readBody(req);
    const entry = {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body: body.toString('utf8'),
    };
    requests.push(entry);
    for (const listener of listeners) await listener(entry);

    if (failures.left > 0) {
      failures.left -= 1;
      return sendJson(res, failures.status, { error: 'The stand-in was told to fail this request.' }, failures.headers);
    }

    const parts = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
    if (parts[0] === 'functions' && parts.length === 2) return callFunction(parts[1], req, body, res);
    if (parts[0] === 'api' && parts[1] === 'apps') return appsApi(parts.slice(2), url, req, res);
    if (parts[0] === '__host' && parts.length >= 2) return fileHost(parts[1], url, res);
    // Like any published single-page app, every other address answers with the app's page.
    if (req.method === 'GET' || req.method === 'HEAD') return sendText(res, 200, HTML, APP_PAGE);
    return sendText(res, 404, HTML, NOT_FOUND_PAGE);
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) res.destroy();
      else sendJson(res, 500, { error: 'The stand-in itself failed.', message: String(error?.message ?? error) });
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;

  return {
    /** Stands for the app's own address: functions answer under `/functions/<name>`. */
    url: origin,
    /** Stands for https://app.base44.com. */
    apiUrl: origin,
    doorUrl: `${origin}/functions/exportEntities`,
    /** Base44 origin → where the stand-in serves it. Used to redirect file downloads in tests and the demo. */
    hostMap: Object.fromEntries([...FILE_HOSTS, APP_HOST].map((host) => [`https://${host}`, `${origin}/__host/${host}`])),
    token,
    owner,
    store,
    files,
    schemas,
    /** Every request received, in order: `{method, path, query, headers, body}`. */
    requests,
    /** The SDK handed to functions. `sdk.writes` lists every write a function made. */
    sdk: functionSdk,

    /** Installs a function file under `/functions/<name>`, with `key` as the app secret MIGRATION_API_KEY. */
    setDoor(source, key, name = 'exportEntities') {
      doors.set(name, loadDoor(source, {
        secrets: { MIGRATION_API_KEY: key },
        createClientFromRequest: functionSdk.createClientFromRequest,
      }));
    },

    /** The next `count` requests answer with `status` instead of doing their work. */
    failNext(count, status = 500, headers = {}) {
      failures = { left: count, status, headers };
    },

    /** Calls `listener(request)` before each request is handled. Returns a function that stops it. */
    onRequest(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    close() {
      return new Promise((resolve) => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      });
    },
  };
}

// Copying the files that records point to into the export folder: files/<aa>/<sha256 of the address>.<ext>,
// with a list of what was copied (files.jsonl) and of which record points to which file (file-refs.jsonl).
import { createHash } from 'node:crypto';
import { appendFile, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { readJsonl, writeFileAtomic } from '../core/fsx.mjs';
import { census, classifyUrl, extractUrls, MIME_BY_EXT } from './fileurls.mjs';

const MB = 1024 * 1024;
const TRIES = 3;
const FIRST_WAIT_MS = 1000;
/** Types that say nothing about what a file is. */
const GENERIC = new Set(['application/octet-stream', 'binary/octet-stream']);
const BUSY = new Set([408, 425, 429]);
const LISTED_PATH = /^files\/[0-9a-f]{2}\/[0-9a-f]{64}\.[a-z0-9]{1,10}$/;

const EXT_BY_MIME = new Map();
for (const [ext, type] of Object.entries(MIME_BY_EXT)) if (!EXT_BY_MIME.has(type)) EXT_BY_MIME.set(type, ext);

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/**
 * A size in words: bytes, KB or MB.
 *
 * @param {number} bytes
 * @returns {string}
 */
export function formatSize(bytes) {
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
}

/** The extension an address ends with, in small letters; `null` when it has none that looks like one. */
function extOf(url) {
  return /\.([A-Za-z0-9]{1,10})$/.exec(new URL(url).pathname)?.[1].toLowerCase() ?? null;
}

/** A public file of the app that is gone from its address may have moved to the media host. */
function movedAddress(url) {
  const rest = /^https?:\/\/base44\.app\/api\/apps\/[^/]+\/files\/public\/(.+)$/i.exec(url)?.[1];
  return rest === undefined ? null : `https://media.base44.com/images/public/${rest}`;
}

// ---------------------------------------------------------------- private files

/** A field named like the one Base44 hands out for a private file: file_uri, reportUri, … */
const URI_NAME = /(?:^|_)uri$/i;
const URI_NAME_CAMEL = /[a-z0-9]Uri$/;
/** A value that names a place in the private storage, with or without a scheme of its own. */
const PRIVATE_VALUE = /^(?:[a-z][a-z0-9+.-]*:\/\/)?private\/\S+$/i;
const WEB = /^https?:\/\//i;

/**
 * Call `note` with the path of every field of a record that may hold a private file. Such a file
 * has no public address, so nothing can be downloaded: all there is to do is to tell.
 */
function notePrivate(record, note) {
  const visit = (value, field, name) => {
    if (typeof value === 'string') {
      const text = value.trim();
      if (text === '' || WEB.test(text)) return;
      if (URI_NAME.test(name) || URI_NAME_CAMEL.test(name) || PRIVATE_VALUE.test(text)) note(field);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, field, name);
    } else if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) visit(item, field === '' ? key : `${field}.${key}`, key);
    }
  };
  visit(record, '', '');
}

// ---------------------------------------------------------------- the list

/** One line of files.jsonl, its keys always in the same order. */
function listLine({ source_url, form, status, path: where = null, bytes = null, content_type = null, sha256: hash = null, fetched_from, error, uploaded }, refs) {
  return {
    source_url,
    form,
    status,
    path: where,
    bytes,
    content_type,
    sha256: hash,
    ...(fetched_from === undefined ? {} : { fetched_from }),
    ...(error === undefined ? {} : { error }),
    refs,
    ...(uploaded === undefined ? {} : { uploaded }),
  };
}

/** What files.jsonl says so far, by address. A line that cannot be read (a run that was cut off) is left out. */
async function readList(file) {
  let raw = '';
  try {
    raw = await readFile(file, 'utf8');
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const listed = new Map();
  for (const line of raw.split('\n')) {
    let entry = null;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry !== null && typeof entry === 'object' && typeof entry.source_url === 'string') listed.set(entry.source_url, entry);
  }
  return { listed, endsMidLine: raw !== '' && !raw.endsWith('\n') };
}

async function isFile(file) {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- one file

/**
 * Ask for one address once, and write what comes to its place in the folder.
 *
 * @returns {Promise<{kind: 'ok', path: string, bytes: number, sha256: string, contentType: string}
 *   | {kind: 'skipped', bytes: number|null, contentType: string, message: string}
 *   | {kind: 'later'}
 *   | {kind: 'error', message: string, again: boolean, status?: number}>}
 */
async function attempt(realUrl, item, run) {
  const controller = new AbortController();
  let late = false;
  let timer;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      late = true;
      controller.abort();
    }, run.timeoutMs);
  };
  const tooLate = { kind: 'error', message: 'The host did not answer in time.', again: true };

  let response;
  let reserved = 0;
  let temp = null;
  let kept = false;
  arm();
  try {
    try {
      response = await run.fetch(realUrl, { signal: controller.signal });
    } catch (err) {
      if (late) return tooLate;
      // A connection that failed is a TypeError, one that was cut an AbortError. Anything else is a fault of this program.
      if (!(err instanceof TypeError) && err?.name !== 'AbortError') throw err;
      const found = err?.cause?.code ?? err?.code;
      const code = typeof found === 'string' && /^[A-Z][A-Z0-9_]*$/.test(found) ? ` (${found})` : '';
      return { kind: 'error', message: `The host could not be reached${code}.`, again: true };
    }

    const { status } = response;
    if (status === 404) return { kind: 'error', status, message: 'The address answered 404: the file is not there any more.', again: false };
    if (status === 401 || status === 403) return { kind: 'error', status, message: `The address answered ${status}: the file is not public.`, again: false };
    if (status < 200 || status > 299) return { kind: 'error', status, message: `The address answered ${status}.`, again: status >= 500 || BUSY.has(status) };

    const served = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const urlExt = extOf(item.url);
    if (served === 'text/html' && urlExt !== 'html' && urlExt !== 'htm') {
      return { kind: 'error', message: 'The address answered with a web page instead of the file.', again: false };
    }
    const contentType = served === '' || GENERIC.has(served) ? MIME_BY_EXT[urlExt] ?? 'application/octet-stream' : served;
    const ext = urlExt ?? EXT_BY_MIME.get(contentType) ?? 'bin';

    const overFile = (size) => ({ kind: 'skipped', bytes: size, contentType, message: `It is ${size === null ? '' : `${formatSize(size)}, `}over the limit of ${run.maxFileMb} MB for one file.` });
    const overRun = (size) => ({ kind: 'skipped', bytes: size, contentType, message: `It is ${size === null ? '' : `${formatSize(size)}, `}over the limit of ${run.maxTotalMb} MB for one run.` });

    const announced = response.headers.get('content-length');
    const length = announced !== null && /^\d+$/.test(announced) ? Number(announced) : null;
    if (length !== null) {
      if (length > run.maxFileBytes) return overFile(length);
      if (run.budget !== null) {
        if (length > run.budget) return overRun(length);
        if (run.used + length > run.budget) return { kind: 'later' };
        reserved = length;
        run.used += length;
      }
    }

    const rel = `files/${item.name.slice(0, 2)}/${item.name}.${ext}`;
    const target = path.join(run.dir, rel);
    await mkdir(path.dirname(target), { recursive: true });
    temp = `${target}.${process.pid}.tmp`;
    const handle = await open(temp, 'w');
    const hash = createHash('sha256');
    let size = 0;
    try {
      const reader = response.body?.getReader();
      for (;;) {
        let chunk;
        try {
          chunk = reader === undefined ? { done: true } : await reader.read();
        } catch {
          return late ? tooLate : { kind: 'error', message: 'The download broke off before the end.', again: true };
        }
        if (chunk.done) break;
        arm();
        size += chunk.value.length;
        if (size > run.maxFileBytes) return overFile(null);
        if (length === null && run.budget !== null) {
          reserved += chunk.value.length;
          run.used += chunk.value.length;
          if (size > run.budget) return overRun(null);
          if (run.used > run.budget) return { kind: 'later' };
        }
        hash.update(chunk.value);
        await handle.write(chunk.value);
      }
    } finally {
      await handle.close();
    }
    if (length !== null && size !== length) return { kind: 'error', message: 'The download broke off before the end.', again: true };

    await rename(temp, target);
    kept = true;
    return { kind: 'ok', path: rel, bytes: size, sha256: hash.digest('hex'), contentType };
  } finally {
    clearTimeout(timer);
    if (!kept) {
      run.used -= reserved;
      if (temp !== null) await rm(temp, { force: true });
    }
    // Whatever is still on its way is given up: the connection closes here.
    controller.abort();
  }
}

/** One address, tried again while the host is busy or the line drops. */
async function withTries(realUrl, item, run) {
  for (let tries = 1; ; tries += 1) {
    const outcome = await attempt(realUrl, item, run);
    if (outcome.kind !== 'error' || !outcome.again || tries === TRIES) return outcome;
    await run.sleep(FIRST_WAIT_MS * 2 ** (tries - 1));
  }
}

/** One file: from its own address, or from where it moved to. */
async function copyOne(item, run) {
  const outcome = await withTries(run.mapped(item.url), item, run);
  if (outcome.kind === 'error' && outcome.status === 404) {
    const moved = movedAddress(item.url);
    if (moved !== null) {
      const second = await withTries(run.mapped(moved), item, run);
      if (second.kind !== 'error') return { ...second, fetchedFrom: moved };
    }
  }
  return outcome;
}

// ---------------------------------------------------------------- the run

/**
 * Find every address in the records of an export folder and copy the files kept by Base44 into it.
 * A file that is there already is not asked for again; a run that stops can be run again.
 *
 * @param {object} options
 * @param {object} options.exp the export folder, from `openExport`
 * @param {number} [options.maxFileMb] a larger file is skipped
 * @param {number|null} [options.maxTotalMb] stop before one run has downloaded more than this
 * @param {Array<string|RegExp>} [options.match] addresses matching one of these are files too
 * @param {boolean} [options.retryErrors] try the files that failed before once more
 * @param {number} [options.concurrency] files downloaded at the same time
 * @param {Record<string, string>} [options.hostMap] origin → where to ask instead; the lists keep the address of the record
 * @param {typeof fetch} [options.fetch]
 * @param {(ms: number) => Promise<unknown>} [options.sleep]
 * @param {() => Date} [options.now]
 * @param {number} [options.timeoutMs] how long a host may stay silent
 * @param {(event: object) => void} [options.onEvent]
 * @returns {Promise<{found: number, ok: number, error: number, skipped: number, pending: number, bytes: number,
 *   downloaded: number, stopped: boolean, census: Array<{host: string, kind: string, count: number}>,
 *   unrecognised: string[], privateHints: Array<{entity: string, field: string, count: number}>}>}
 */
export async function runFiles({ exp, ...options }) {
  const release = await exp.lock('files');
  try {
    return await copyFiles(exp, options);
  } finally {
    await release();
  }
}

async function copyFiles(exp, {
  maxFileMb = 50,
  maxTotalMb = null,
  match = [],
  retryErrors = false,
  concurrency = 6,
  hostMap = {},
  fetch = globalThis.fetch,
  sleep = wait,
  now = () => new Date(),
  timeoutMs = 60_000,
  onEvent = () => {},
}) {
  const extra = match.map((pattern) => (pattern instanceof RegExp ? pattern : new RegExp(pattern)));
  const listFile = path.join(exp.dir, 'files.jsonl');
  const refsFile = path.join(exp.dir, 'file-refs.jsonl');

  // 1. Read every record: which addresses there are, and which record points to which file.
  const found = new Map();
  const kinds = new Map();
  const hints = new Map();
  const refsTemp = `${refsFile}.${process.pid}.tmp`;
  const refs = await open(refsTemp, 'w');
  try {
    // By name, so that the lists come out the same whatever order the entities were copied in.
    for (const entity of Object.keys(exp.manifest.entities).sort()) {
      let records = 0;
      const lines = [];
      for await (const { value: record } of readJsonl(exp.dataPath(entity))) {
        records += 1;
        const mine = new Set();
        for (const url of extractUrls(record)) {
          let kind = kinds.get(url);
          if (kind === undefined) kinds.set(url, kind = classifyUrl(url, extra));
          if (kind.kind !== 'base44-file' || mine.has(url)) continue;
          mine.add(url);
          let item = found.get(url);
          if (item === undefined) found.set(url, item = { url, form: kind.form, name: sha256(url), refs: 0 });
          item.refs += 1;
          lines.push(`${JSON.stringify({ entity, id: record?.id ?? null, source_url: url })}\n`);
        }
        notePrivate(record, (field) => {
          const key = JSON.stringify([entity, field]);
          hints.set(key, (hints.get(key) ?? 0) + 1);
        });
      }
      await refs.write(lines.join(''));
      onEvent({ type: 'scan', entity, records });
    }
    await refs.close();
    await rename(refsTemp, refsFile);
  } catch (err) {
    await refs.close();
    await rm(refsTemp, { force: true });
    throw err;
  }

  // 2. What is there already, and what is still to fetch.
  const maxFileBytes = maxFileMb * MB;
  const budget = maxTotalMb === null ? null : maxTotalMb * MB;
  const { listed, endsMidLine } = await readList(listFile);
  const todo = [];
  for (const item of found.values()) {
    const prior = listed.get(item.url);
    let fetchIt = true;
    if (prior?.status === 'ok') {
      fetchIt = !(typeof prior.path === 'string' && LISTED_PATH.test(prior.path) && await isFile(path.join(exp.dir, prior.path)));
    } else if (prior?.status === 'error') {
      fetchIt = retryErrors;
    } else if (prior?.status === 'skipped') {
      // A size that is known and still over a limit need not be asked for again.
      const size = typeof prior.bytes === 'number' ? prior.bytes : 0;
      fetchIt = size <= maxFileBytes && (budget === null || size <= budget);
    }
    if (fetchIt) todo.push(item);
  }
  onEvent({ type: 'found', found: found.size, todo: todo.length });

  // 3. Fetch, a few at a time. Each result goes to the list at once, so that a run that dies loses nothing.
  const run = {
    dir: exp.dir,
    fetch,
    sleep,
    timeoutMs,
    maxFileMb,
    maxTotalMb,
    maxFileBytes,
    budget,
    used: 0,
    mapped(url) {
      const { origin, pathname, search } = new URL(url);
      return hostMap[origin] === undefined ? url : hostMap[origin] + pathname + search;
    },
  };
  const results = new Map();
  let next = 0;
  let done = 0;
  let downloaded = 0;
  let stopped = false;
  let fault = null;
  let writing = endsMidLine ? appendFile(listFile, '\n') : Promise.resolve();
  const worker = async () => {
    while (next < todo.length && !stopped && fault === null) {
      const item = todo[next];
      next += 1;
      try {
        const outcome = await copyOne(item, run);
        if (outcome.kind === 'later') {
          stopped = true;
          continue;
        }
        const prior = listed.get(item.url);
        const entry = outcome.kind === 'ok'
          ? listLine({
            source_url: item.url, form: item.form, status: 'ok', path: outcome.path, bytes: outcome.bytes, content_type: outcome.contentType, sha256: outcome.sha256,
            fetched_from: outcome.fetchedFrom,
            uploaded: prior?.sha256 === outcome.sha256 ? prior.uploaded : undefined,
          }, item.refs)
          : listLine({
            source_url: item.url, form: item.form, status: outcome.kind, bytes: outcome.bytes ?? null, content_type: outcome.contentType ?? null, error: outcome.message,
          }, item.refs);
        results.set(item.url, entry);
        writing = writing.then(() => appendFile(listFile, `${JSON.stringify(entry)}\n`));
        await writing;
        done += 1;
        if (entry.status === 'ok') downloaded += 1;
        onEvent({ type: 'file', status: entry.status, source_url: item.url, bytes: entry.bytes, done, todo: todo.length });
      } catch (err) {
        fault ??= err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  if (fault !== null) throw fault;

  // 4. The list, in the order the files were found; then the files no record points to any more.
  const waiting = new Set(todo.filter((item) => !results.has(item.url)).map((item) => item.url));
  const counts = { ok: 0, error: 0, skipped: 0 };
  let bytes = 0;
  const lines = [];
  for (const item of found.values()) {
    const prior = listed.get(item.url);
    const entry = results.get(item.url) ?? (prior === undefined ? undefined : listLine(prior, item.refs));
    if (entry === undefined) continue;
    lines.push(entry);
    if (waiting.has(item.url)) continue;
    counts[entry.status] += 1;
    if (entry.status === 'ok') bytes += entry.bytes;
  }
  for (const [url, prior] of listed) if (!found.has(url)) lines.push(listLine(prior, 0));
  await writeFileAtomic(listFile, lines.map((entry) => `${JSON.stringify(entry)}\n`).join(''));

  exp.manifest.files = { found: found.size, ...counts, bytes, updated_at: now().toISOString() };
  await exp.save();

  return {
    found: found.size,
    ...counts,
    pending: waiting.size,
    bytes,
    downloaded,
    stopped,
    census: census(kinds.keys(), extra),
    unrecognised: [...kinds].filter(([, kind]) => kind.kind === 'base44-other').map(([url]) => url),
    privateHints: [...hints]
      .map(([key, count]) => {
        const [entity, field] = JSON.parse(key);
        return { entity, field, count };
      })
      .sort((a, b) => (a.entity === b.entity ? (a.field < b.field ? -1 : 1) : a.entity < b.entity ? -1 : 1)),
  };
}

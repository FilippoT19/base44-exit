// Finding the web addresses inside records, and telling which of them are files kept by Base44.

const WHOLE = /^https?:\/\/\S+$/i;
/** Inside a longer text an address ends at whitespace, a quote, an angle bracket, a backslash or a closing parenthesis. */
const EMBEDDED = /https?:\/\/[^\s"'<>\\)]+/gi;
const SCHEME_ONLY = /^https?:\/\/$/i;

/**
 * Every web address in a value, in the order they appear, at any depth. A text that is one address
 * is taken whole; an address inside a longer text also loses the punctuation that ends a sentence.
 * Field names are not looked at.
 *
 * @param {unknown} value a record, or any part of one
 * @returns {string[]}
 */
export function extractUrls(value) {
  const found = [];
  const visit = (one) => {
    if (typeof one === 'string') {
      const text = one.trim();
      if (WHOLE.test(text)) {
        found.push(text);
        return;
      }
      for (const [match] of text.matchAll(EMBEDDED)) {
        const url = match.replace(/[.,;:]+$/, '');
        if (!SCHEME_ONLY.test(url)) found.push(url);
      }
    } else if (Array.isArray(one)) {
      for (const item of one) visit(item);
    } else if (one !== null && typeof one === 'object') {
      for (const item of Object.values(one)) visit(item);
    }
  };
  visit(value);
  return found;
}

/** The forms a file address on Base44 takes: the host, and how its path begins. Something must follow. */
const FORMS = [
  { form: 'app-files', host: (host) => host === 'base44.app', path: /^\/api\/apps\/[^/]+\/files\/(?:mp\/)?public\/./ },
  { form: 'media', host: (host) => host === 'media.base44.com', path: /^\/(?:images|files)\/public\/./ },
  { form: 'storage', host: (host) => host === 'storage.base44.com', path: /^\/./ },
  { form: 'legacy-storage', host: (host) => host.endsWith('.supabase.co'), path: /^\/storage\/v1\/object\/public\/base44-prod\/./ },
];

const onBase44 = (host) => ['base44.app', 'base44.com'].some((domain) => host === domain || host.endsWith(`.${domain}`));

/**
 * What an address is: a file kept by Base44 (to download), another address on a Base44 host (to
 * look at), or an address somewhere else (left alone).
 *
 * @param {string} url
 * @param {RegExp[]} [extra] patterns of the user's: an address one of them matches is a file too
 * @returns {{kind: 'base44-file'|'base44-other'|'external', host: string, form: 'app-files'|'media'|'storage'|'legacy-storage'|'custom'|null}}
 */
export function classifyUrl(url, extra = []) {
  let host = '';
  let pathname = '';
  try {
    ({ hostname: host, pathname } = new URL(url));
  } catch {
    return { kind: 'external', host: '', form: null };
  }
  const known = FORMS.find((one) => one.host(host) && one.path.test(pathname));
  if (known) return { kind: 'base44-file', host, form: known.form };
  const matches = (pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(url);
  };
  if (extra.some(matches)) return { kind: 'base44-file', host, form: 'custom' };
  return { kind: onBase44(host) ? 'base44-other' : 'external', host, form: null };
}

const KIND_ORDER = ['base44-file', 'base44-other', 'external'];

/**
 * How many of these addresses each host has, by kind: files first, then other Base44 addresses,
 * then the outside; within a kind the host with the most addresses comes first.
 *
 * @param {Iterable<string>} urls
 * @param {RegExp[]} [extra]
 * @returns {Array<{host: string, kind: 'base44-file'|'base44-other'|'external', count: number}>}
 */
export function census(urls, extra = []) {
  const rows = new Map();
  for (const url of urls) {
    const { host, kind } = classifyUrl(url, extra);
    if (host === '') continue;
    const key = `${kind} ${host}`;
    const row = rows.get(key) ?? { host, kind, count: 0 };
    row.count += 1;
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
    || b.count - a.count
    || (a.host < b.host ? -1 : 1));
}

/**
 * The content type that goes with a file extension. Where several extensions share a type, the
 * usual one comes first: it names a file whose address has no extension.
 */
export const MIME_BY_EXT = Object.freeze({
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  pdf: 'application/pdf',
  txt: 'text/plain',
  csv: 'text/csv',
  html: 'text/html',
  htm: 'text/html',
  md: 'text/markdown',
  json: 'application/json',
  xml: 'application/xml',
  zip: 'application/zip',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  bin: 'application/octet-stream',
});

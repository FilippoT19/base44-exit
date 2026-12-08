import { inflateRawSync } from 'node:zlib';

import { Failure } from './errors.mjs';

const END_RECORD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const CENTRAL_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;
const UNZIP_HINT = 'Unzip it yourself and pass the folder instead.';

/**
 * Read the index of a zip archive held in memory. Entries are unpacked only when `read()` is called.
 * Handles stored and deflated entries, which is what Base44 and every common zip tool produce.
 *
 * @param {Buffer} buf
 * @returns {Map<string, {size: number, read(): Buffer}>} path (forward slashes) → entry
 */
export function readZip(buf) {
  const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);

  // The end record is the last 22 bytes, or sits before a trailing comment of up to 65,535 bytes.
  let end = -1;
  for (let at = data.length - 22, stop = Math.max(0, data.length - 22 - 0xffff); at >= stop; at--) {
    if (data.readUInt32LE(at) === END_RECORD) { end = at; break; }
  }
  if (end < 0) throw new Failure('This is not a zip file, or it is damaged.', { hint: UNZIP_HINT });

  const count = data.readUInt16LE(end + 10);
  const indexSize = data.readUInt32LE(end + 12);
  const indexAt = data.readUInt32LE(end + 16);
  const hasLocator = end >= 20 && data.readUInt32LE(end - 20) === ZIP64_LOCATOR;
  if (hasLocator || count === 0xffff || indexSize === 0xffffffff || indexAt === 0xffffffff) throw tooLarge();
  if (indexAt + indexSize > end) throw damaged('its index points outside the file');

  const entries = new Map();
  let at = indexAt;
  for (let k = 0; k < count; k++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== CENTRAL_ENTRY) throw damaged('its index is cut short');
    const flags = data.readUInt16LE(at + 8);
    const method = data.readUInt16LE(at + 10);
    const packed = data.readUInt32LE(at + 20);
    const size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    const localAt = data.readUInt32LE(at + 42);
    const rawName = data.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;

    if (flags & 1) throw new Failure('This zip file is protected by a password.', { hint: UNZIP_HINT });
    if (packed === 0xffffffff || size === 0xffffffff || localAt === 0xffffffff) throw tooLarge();

    const name = cleanName(rawName);
    if (name === null) continue;
    entries.set(name, { size, read: () => readEntry(data, { name, method, packed, size, localAt }) });
  }
  return entries;
}

/** Forward slashes only; folders, absolute paths and paths that climb out of the archive are dropped. */
function cleanName(rawName) {
  const name = rawName.replaceAll('\\', '/');
  if (name === '' || name.endsWith('/')) return null;
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return null;
  const parts = name.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.length === 0 || parts.includes('..')) return null;
  return parts.join('/');
}

function readEntry(data, entry) {
  const at = entry.localAt;
  if (at + 30 > data.length || data.readUInt32LE(at) !== LOCAL_ENTRY) {
    throw damaged(`"${entry.name}" cannot be found inside it`);
  }
  const start = at + 30 + data.readUInt16LE(at + 26) + data.readUInt16LE(at + 28);
  const body = data.subarray(start, start + entry.packed);
  if (body.length !== entry.packed) throw damaged(`"${entry.name}" is cut short`);

  if (entry.method === 0) return Buffer.from(body);
  if (entry.method === 8) {
    try {
      // The declared size is the ceiling, so a crafted archive cannot unpack into more than it promised.
      return inflateRawSync(body, { maxOutputLength: Math.max(entry.size, 1) });
    } catch (cause) {
      throw new Failure(`This zip file is damaged: "${entry.name}" cannot be unpacked.`, { hint: UNZIP_HINT, cause });
    }
  }
  throw new Failure(`"${entry.name}" is packed in a way this tool cannot read.`, { hint: UNZIP_HINT });
}

function damaged(what) {
  return new Failure(`This zip file is damaged: ${what}.`, { hint: UNZIP_HINT });
}

function tooLarge() {
  return new Failure('This zip file is too large for the built-in reader (it uses the zip64 format).', { hint: UNZIP_HINT });
}

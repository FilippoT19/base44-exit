import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * A stand-in for an output stream: it keeps what was written.
 * @param {{tty?: boolean, columns?: number}} [options]
 */
export function sink({ tty = false, columns } = {}) {
  const chunks = [];
  const stream = {
    isTTY: tty,
    write: (text) => {
      chunks.push(String(text));
      return true;
    },
    text: () => chunks.join(''),
  };
  if (columns !== undefined) stream.columns = columns;
  return stream;
}

/**
 * Everything `main` takes from the outside world, replaced by things a test can read.
 * Extra keys (`now`, `fetch`, `commands`) are passed through as they are.
 */
export function fakeIo({ tty = false, columns, env = {}, cwd = process.cwd(), ...rest } = {}) {
  return { stdout: sink({ tty, columns }), stderr: sink({ tty }), env, cwd, ...rest };
}

/** A new empty folder that is removed when the test ends. */
export async function tempDir(t, prefix = 'b44x-') {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Write `{relative path: content}` under a folder, creating the folders on the way. */
export async function writeTree(dir, files) {
  for (const [rel, data] of Object.entries(files)) {
    const file = path.join(dir, rel);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, data);
  }
}

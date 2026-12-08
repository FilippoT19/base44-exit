// Runs a Base44 backend function file on this machine, the way the tests and the demo need it.
// A function file is Deno code: one import of the Base44 SDK, then a call to Deno.serve(handler).
// This drops the import, hands the code a small Deno of its own and returns the handler.
//
// It runs the code it is given, so it is only ever given the export function this project generates.

const IMPORT_LINE = /^\s*import\s/;
const SDK_IMPORT = /from\s+['"]npm:@base44\/sdk@[\w.-]+['"]/;

/**
 * @param {string} source  the text of an `entry.ts` written as plain JavaScript
 * @param {{secrets?: Record<string, string|undefined>, createClientFromRequest: (req: Request) => object}} options
 * @returns {(req: Request) => Promise<Response>}
 */
export function loadDoor(source, { secrets = {}, createClientFromRequest }) {
  const lines = source.split('\n');
  const imports = lines.filter((line) => IMPORT_LINE.test(line));
  if (imports.length !== 1 || !SDK_IMPORT.test(imports[0])) {
    throw new Error(`The function file must have exactly one import line, the Base44 SDK. It has ${imports.length}.`);
  }
  const body = lines.filter((line) => !IMPORT_LINE.test(line)).join('\n');
  if (!/Deno\.serve\s*\(/.test(body)) {
    throw new Error('The function file never calls Deno.serve(handler).');
  }

  let handler = null;
  const Deno = {
    serve(fn) {
      handler = fn;
    },
    env: { get: (name) => secrets[name] },
  };

  new Function('Deno', 'createClientFromRequest', body)(Deno, createClientFromRequest);

  if (typeof handler !== 'function') {
    throw new Error('Deno.serve was not given a handler function.');
  }
  return async (req) => handler(req);
}

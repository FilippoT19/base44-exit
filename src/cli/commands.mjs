// Every command, with its flags. This table is the single source for argument checking,
// for --help and for docs/commands.md.

const EXPORT_DIR = { type: 'string', value: 'dir', help: 'The export folder', default: './base44-export' };
const DOOR_URL = { type: 'string', value: 'url', help: 'Address of the export function (or set BASE44_EXIT_DOOR_URL)' };
const APP_ID = { type: 'string', value: 'id', help: 'Base44 app id, to read through the Apps API with BASE44_ACCESS_TOKEN' };
const SUPABASE_URL = { type: 'string', value: 'url', help: 'Your Supabase project address (or set SUPABASE_URL)' };

/**
 * @typedef {{type: 'string'|'boolean', short?: string, multiple?: boolean, help: string, default?: string|number, value?: string}} OptionSpec
 * @typedef {{group: string, summary: string, usage: string, details?: string[], examples?: string[],
 *   options: Record<string, OptionSpec>, load: () => Promise<{run(ctx: object): Promise<object|void>}>}} CommandSpec
 */

/** @type {Record<string, CommandSpec>} */
export const COMMANDS = {
  scan: {
    group: 'Look first',
    summary: 'Read an exported Base44 project and report what still depends on Base44',
    usage: 'scan [path]',
    details: [
      'path is the folder, or the .zip, of the code you exported from Base44. Without it, the config',
      'file says where the project is. Nothing is sent anywhere, unless you pass --app-id: the scan only',
      'reads files on this computer.',
    ],
    examples: ['base44-exit scan ./my-app', 'base44-exit scan ./my-app.zip --out ./report', 'base44-exit scan ./my-app --json'],
    options: {
      out: { type: 'string', value: 'dir', help: 'Where to write the report', default: './base44-exit-report' },
      'no-report': { type: 'boolean', help: 'Print the summary only and write no files' },
      'app-id': { type: 'string', value: 'id', help: 'With BASE44_ACCESS_TOKEN: read the entity list from the Apps API when the export has no entity files' },
    },
    load: () => import('./scan.mjs'),
  },

  demo: {
    group: 'Look first',
    summary: 'Run the whole journey on a made-up sample app, on this computer only',
    usage: 'demo',
    details: ['Needs no account and no network. It shows every step with its real output.'],
    examples: ['base44-exit demo', 'base44-exit demo --out ./demo'],
    options: {
      out: { type: 'string', value: 'dir', help: 'Where to put the demo files (default: a new folder in the system temp folder)' },
    },
    load: () => import('./demo.mjs'),
  },

  init: {
    group: 'Copy your data out',
    summary: 'Create the config file and .env.example in this folder',
    usage: 'init',
    details: [
      'Writes base44-exit.config.json and .env.example, and adds .env and the export folder to .gitignore.',
      'Secrets never go in the config file: they go in .env. Nothing that is already there is replaced.',
    ],
    examples: ['base44-exit init', 'base44-exit init --project ./my-app'],
    options: {
      project: { type: 'string', value: 'dir', help: 'Folder of your exported Base44 project' },
      'door-url': DOOR_URL,
      'supabase-url': SUPABASE_URL,
      force: { type: 'boolean', help: 'Replace an existing config file with a new one' },
    },
    load: () => import('./init.mjs'),
  },

  door: {
    group: 'Copy your data out',
    summary: 'Write the read-only export function to add to your Base44 app',
    usage: 'door [project]',
    details: [
      'The "door" is a small backend function you add to your own Base44 app. It can only read,',
      'only the entities you list, and only for a caller that knows its key.',
      'project is the folder, or the .zip, of your exported code; without it, the config file says where',
      'it is. The command writes the file and makes the key. It changes nothing on Base44.',
    ],
    examples: ['base44-exit door ./my-app', 'base44-exit door --entities Customer,Order --print'],
    options: {
      entities: { type: 'string', value: 'A,B', help: 'The entities to serve, instead of the ones found in the project (User is always added)' },
      out: { type: 'string', value: 'file', help: 'Where to write the function file (default: in the project, next to its other functions)' },
      function: { type: 'string', value: 'name', help: 'Name of the function', default: 'exportEntities' },
      'no-redact': { type: 'boolean', help: 'Send secret-looking fields as they are instead of "[redacted]"' },
      'no-env': { type: 'boolean', help: 'Print the key instead of saving it to .env' },
      print: { type: 'boolean', help: 'Print the function instead of writing a file' },
      force: { type: 'boolean', help: 'Replace an existing function file' },
    },
    load: () => import('./door.mjs'),
  },

  pull: {
    group: 'Copy your data out',
    summary: 'Copy every record and user into a local export folder',
    usage: 'pull',
    details: [
      'Reads through the door (--door-url and BASE44_EXIT_DOOR_KEY) or, without a door, through the',
      'Apps API (--app-id and BASE44_ACCESS_TOKEN). Never writes to Base44. Run it again at any time:',
      'later runs fetch only what changed.',
    ],
    examples: ['base44-exit pull', 'base44-exit pull --full', 'base44-exit pull --entities Customer,Order --last-days AuditLog=365'],
    options: {
      export: EXPORT_DIR,
      'door-url': DOOR_URL,
      'app-id': APP_ID,
      project: { type: 'string', value: 'dir', help: 'Exported project folder, to save each entity\'s schema next to its data' },
      entities: { type: 'string', value: 'A,B', help: 'Copy only these entities' },
      full: { type: 'boolean', help: 'Read everything again and detect records deleted on Base44' },
      'page-size': { type: 'string', value: 'n', help: 'Records per request, 1 to 5000', default: 1000 },
      paging: { type: 'string', value: 'skip|cursor', help: 'How to page through an entity', default: 'skip' },
      'last-days': { type: 'string', value: 'Entity=N', multiple: true, help: 'For one entity, copy only records changed in the last N days' },
      concurrency: { type: 'string', value: 'n', help: 'Entities copied at the same time', default: 3 },
      force: { type: 'boolean', help: 'Use the export folder even inside a git repository that does not ignore it' },
    },
    load: () => import('./pull.mjs'),
  },

  files: {
    group: 'Copy your data out',
    summary: 'Download every file your records point to on Base44',
    usage: 'files',
    details: ['Run it after pull. Files already downloaded are not downloaded again.'],
    examples: ['base44-exit files', 'base44-exit files --max-file-mb 200 --retry-errors'],
    options: {
      export: EXPORT_DIR,
      'max-file-mb': { type: 'string', value: 'n', help: 'Skip files larger than this', default: 50 },
      'max-total-mb': { type: 'string', value: 'n', help: 'Stop once this much has been downloaded in one run' },
      match: { type: 'string', value: 'regex', multiple: true, help: 'Also treat addresses matching this pattern as files to download' },
      'retry-errors': { type: 'boolean', help: 'Try again the files that failed last time' },
      concurrency: { type: 'string', value: 'n', help: 'Files downloaded at the same time', default: 6 },
    },
    load: () => import('./files.mjs'),
  },

  schema: {
    group: 'Build the new database',
    summary: 'Generate the Postgres tables, loaders and access rules from the export',
    usage: 'schema',
    details: ['Reads only the export folder. Writes SQL files for you to read and run; it changes no database.'],
    examples: ['base44-exit schema', 'base44-exit schema --migrations ./supabase/migrations'],
    options: {
      export: EXPORT_DIR,
      'dormant-days': { type: 'string', value: 'n', help: 'Days without a change before an entity is called dormant', default: 60 },
      'users-table': { type: 'string', value: 'name', help: 'Table that receives the User entity', default: 'profiles' },
      migrations: { type: 'string', value: 'dir', help: 'Also write one migration file into this folder' },
    },
    load: () => import('./schema.mjs'),
  },

  push: {
    group: 'Build the new database',
    summary: 'Load the export into your Supabase project',
    usage: 'push',
    details: [
      'Needs SUPABASE_URL and SUPABASE_SECRET_KEY, and the generated SQL already run in your project.',
      'Safe to run again: records are matched by their Base44 id.',
    ],
    examples: ['base44-exit push --dry-run', 'base44-exit push', 'base44-exit push --users --dry-run', 'base44-exit push --files'],
    options: {
      export: EXPORT_DIR,
      'supabase-url': SUPABASE_URL,
      entities: { type: 'string', value: 'A,B', help: 'Load only these entities' },
      users: { type: 'boolean', help: 'Also create a sign-in account for every Base44 user (no password, no e-mail sent)' },
      files: { type: 'boolean', help: 'Also upload the downloaded files to Supabase Storage' },
      bucket: { type: 'string', value: 'name', help: 'Storage bucket for the files', default: 'base44-files' },
      'private-bucket': { type: 'boolean', help: 'Make the bucket private and leave file addresses in the data unchanged' },
      'dry-run': { type: 'boolean', help: 'Say what would be done and change nothing' },
      'skip-loaders': { type: 'boolean', help: 'Fill the landing zone only; do not fill the typed tables' },
    },
    load: () => import('./push.mjs'),
  },

  verify: {
    group: 'Build the new database',
    summary: 'Count everything on both sides and say whether anything is missing',
    usage: 'verify',
    details: ['Compares Base44, the export folder, the landing zone and the typed tables, entity by entity.'],
    examples: ['base44-exit verify', 'base44-exit verify --offline', 'base44-exit verify --strict --json'],
    options: {
      export: EXPORT_DIR,
      'door-url': DOOR_URL,
      'app-id': APP_ID,
      'supabase-url': SUPABASE_URL,
      offline: { type: 'boolean', help: 'Compare the export folder with what was recorded when it was pulled; use no network' },
      strict: { type: 'boolean', help: 'Exit with code 1 unless every side could be checked' },
    },
    load: () => import('./verify.mjs'),
  },
};

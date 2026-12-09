<!-- Generated from docs/commands.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->

# Commands

Every command and option. The part between the two marks is generated from the same table that
`--help` uses (`node scripts/gen-command-docs.mjs`), so the two cannot disagree.

Install the tool as the [README](https://github.com/FilippoT19/base44-exit/blob/main/README.md#install) shows, then run any command as
`base44-exit <command>`.

The usual order:

```bash
base44-exit scan ./my-app      # what is in the app, and what it depends on
base44-exit init               # config file, .env.example and .gitignore lines
base44-exit door ./my-app      # the read-only function to add to the app
base44-exit pull               # every record
base44-exit files              # every file
base44-exit schema             # SQL for Postgres, and a usage report
base44-exit push --users --files
base44-exit verify             # the same counts everywhere
```

`base44-exit demo` runs all of it against a sample app on your own machine.

<!-- commands:start -->

## base44-exit scan [path]

Read an exported Base44 project and report what still depends on Base44.

path is the folder, or the .zip, of the code you exported from Base44. Without it, the config
file says where the project is. Nothing is sent anywhere, unless you pass --app-id: the scan only
reads files on this computer.

| Option | What it does |
|---|---|
| `--out <dir>` | Where to write the report. Default: `./base44-exit-report`. |
| `--no-report` | Print the summary only and write no files |
| `--app-id <id>` | With BASE44_ACCESS_TOKEN: read the entity list from the Apps API when the export has no entity files |

```bash
base44-exit scan ./my-app
base44-exit scan ./my-app.zip --out ./report
base44-exit scan ./my-app --json
```

## base44-exit demo

Run the whole journey on a made-up sample app, on this computer only.

Needs no account and no network. It shows every step with its real output.

| Option | What it does |
|---|---|
| `--out <dir>` | Where to put the demo files (default: a new folder in the system temp folder) |

```bash
base44-exit demo
base44-exit demo --out ./demo
```

## base44-exit init

Create the config file and .env.example in this folder.

Writes base44-exit.config.json and .env.example, and adds .env and the export folder to .gitignore.
Secrets never go in the config file: they go in .env. Nothing that is already there is replaced.

| Option | What it does |
|---|---|
| `--project <dir>` | Folder of your exported Base44 project |
| `--door-url <url>` | Address of the export function (or set BASE44_EXIT_DOOR_URL) |
| `--supabase-url <url>` | Your Supabase project address (or set SUPABASE_URL) |
| `--force` | Replace an existing config file with a new one |

```bash
base44-exit init
base44-exit init --project ./my-app
```

## base44-exit door [project]

Write the read-only export function to add to your Base44 app.

The "door" is a small backend function you add to your own Base44 app. It can only read,
only the entities you list, and only for a caller that knows its key.
project is the folder, or the .zip, of your exported code; without it, the config file says where
it is. The command writes the file and makes the key. It changes nothing on Base44.

| Option | What it does |
|---|---|
| `--entities <A,B>` | The entities to serve, instead of the ones found in the project (User is always added) |
| `--out <file>` | Where to write the function file (default: in the project, next to its other functions) |
| `--function <name>` | Name of the function. Default: `exportEntities`. |
| `--no-redact` | Send secret-looking fields as they are instead of "[redacted]" |
| `--no-env` | Print the key instead of saving it to .env |
| `--print` | Print the function instead of writing a file |
| `--force` | Replace an existing function file |

```bash
base44-exit door ./my-app
base44-exit door --entities Customer,Order --print
```

## base44-exit pull

Copy every record and user into a local export folder.

Reads through the door (--door-url and BASE44_EXIT_DOOR_KEY) or, without a door, through the
Apps API (--app-id and BASE44_ACCESS_TOKEN). Never writes to Base44. Run it again at any time:
later runs fetch only what changed.

| Option | What it does |
|---|---|
| `--export <dir>` | The export folder. Default: `./base44-export`. |
| `--door-url <url>` | Address of the export function (or set BASE44_EXIT_DOOR_URL) |
| `--app-id <id>` | Base44 app id, to read through the Apps API with BASE44_ACCESS_TOKEN |
| `--project <dir>` | Exported project folder, to save each entity's schema next to its data |
| `--entities <A,B>` | Copy only these entities |
| `--full` | Read everything again and detect records deleted on Base44 |
| `--page-size <n>` | Records per request, 1 to 5000. Default: `1000`. |
| `--paging <skip|cursor>` | How to page through an entity. Default: `skip`. |
| `--last-days <Entity=N>` | For one entity, copy only records changed in the last N days. Can be given more than once. |
| `--concurrency <n>` | Entities copied at the same time. Default: `3`. |
| `--force` | Use the export folder even inside a git repository that does not ignore it |

```bash
base44-exit pull
base44-exit pull --full
base44-exit pull --entities Customer,Order --last-days AuditLog=365
```

## base44-exit files

Download every file your records point to on Base44.

Run it after pull. Files already downloaded are not downloaded again.

| Option | What it does |
|---|---|
| `--export <dir>` | The export folder. Default: `./base44-export`. |
| `--max-file-mb <n>` | Skip files larger than this. Default: `50`. |
| `--max-total-mb <n>` | Stop once this much has been downloaded in one run |
| `--match <regex>` | Also treat addresses matching this pattern as files to download. Can be given more than once. |
| `--retry-errors` | Try again the files that failed last time |
| `--concurrency <n>` | Files downloaded at the same time. Default: `6`. |

```bash
base44-exit files
base44-exit files --max-file-mb 200 --retry-errors
```

## base44-exit schema

Generate the Postgres tables, loaders and access rules from the export.

Reads only the export folder. Writes SQL files for you to read and run; it changes no database.

| Option | What it does |
|---|---|
| `--export <dir>` | The export folder. Default: `./base44-export`. |
| `--dormant-days <n>` | Days without a change before an entity is called dormant. Default: `60`. |
| `--users-table <name>` | Table that receives the User entity. Default: `profiles`. |
| `--migrations <dir>` | Also write one migration file into this folder |

```bash
base44-exit schema
base44-exit schema --migrations ./supabase/migrations
```

## base44-exit push

Load the export into your Supabase project.

Needs SUPABASE_URL and SUPABASE_SECRET_KEY, and the generated SQL already run in your project.
Safe to run again: records are matched by their Base44 id.

| Option | What it does |
|---|---|
| `--export <dir>` | The export folder. Default: `./base44-export`. |
| `--supabase-url <url>` | Your Supabase project address (or set SUPABASE_URL) |
| `--entities <A,B>` | Load only these entities |
| `--users` | Also create a sign-in account for every Base44 user (no password, no e-mail sent) |
| `--files` | Also upload the downloaded files to Supabase Storage |
| `--bucket <name>` | Storage bucket for the files. Default: `base44-files`. |
| `--private-bucket` | Make the bucket private and leave file addresses in the data unchanged |
| `--dry-run` | Say what would be done and change nothing |
| `--skip-loaders` | Fill the landing zone only; do not fill the typed tables |

```bash
base44-exit push --dry-run
base44-exit push
base44-exit push --users --dry-run
base44-exit push --files
```

## base44-exit verify

Count everything on both sides and say whether anything is missing.

Compares Base44, the export folder, the landing zone and the typed tables, entity by entity.

| Option | What it does |
|---|---|
| `--export <dir>` | The export folder. Default: `./base44-export`. |
| `--door-url <url>` | Address of the export function (or set BASE44_EXIT_DOOR_URL) |
| `--app-id <id>` | Base44 app id, to read through the Apps API with BASE44_ACCESS_TOKEN |
| `--supabase-url <url>` | Your Supabase project address (or set SUPABASE_URL) |
| `--offline` | Compare the export folder with what was recorded when it was pulled; use no network |
| `--strict` | Exit with code 1 unless every side could be checked |

```bash
base44-exit verify
base44-exit verify --offline
base44-exit verify --strict --json
```

## Options every command takes

| Option | What it does |
|---|---|
| `--help`, `-h` | Show help |
| `--version`, `-v` | Print the version |
| `--json` | Print the result as JSON, and nothing else, on standard output |
| `--no-color` | No colours (also when NO_COLOR is set) |
| `--quiet`, `-q` | Print warnings and errors only |
| `--config <file>` | Config file to use instead of ./base44-exit.config.json |
| `--env-file <file>` | File to read secrets from instead of ./.env |

<!-- commands:end -->

## Settings from the environment

Secrets are read from the environment, or from `.env` in the folder you run in (`--env-file` for
another file). They never go in the config file.

| Variable | Used by | What it is |
|---|---|---|
| `BASE44_EXIT_DOOR_URL` | `pull`, `verify` | Address of the export function, `https://<app-address>/functions/exportEntities` |
| `BASE44_EXIT_DOOR_KEY` | `door`, `pull`, `verify` | The door's key. `door` generates it; you add the same value to the app as the secret `MIGRATION_API_KEY` |
| `BASE44_APP_ID` | `scan`, `pull`, `verify` | The app id, for reading through the Apps API |
| `BASE44_ACCESS_TOKEN` | `scan`, `pull`, `verify` | A Base44 personal access token; read-only is enough |
| `BASE44_API_URL` | | Another address for the Apps API; only for testing |
| `SUPABASE_URL` | `push`, `verify` | Your Supabase project address |
| `SUPABASE_SECRET_KEY` | `push`, `verify` | The project's secret key. The older name `SUPABASE_SERVICE_ROLE_KEY` is also read |
| `NO_COLOR` | all | Any value switches colours off |

## The config file

`base44-exit.config.json`, written by `init`. It holds no secrets and can be committed: the project
folder, the export folder, the door's address, and options for `pull`, `files` and `schema` that you
would otherwise repeat on the command line. `--config <file>` uses another one.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Done |
| 1 | It ran and something is wrong: a count differs, a download failed, a server refused |
| 2 | The command line is wrong: an unknown option, a missing value |

With `--json`, standard output holds one JSON object and nothing else; messages for people go to
standard error. On failure the object has an `error` field.

## What ends up in the export folder

```text
base44-export/
  manifest.json            what was copied, when, how many
  schemas/<Entity>.json    each entity's schema
  data/<Entity>.jsonl      one record per line, as Base44 sent it
  data/<Entity>.deleted.jsonl   records that disappeared on Base44 (after pull --full)
  files/                   the downloaded files
  files.jsonl              one line per file: size, type, checksum
  file-refs.jsonl          which record uses which file
  sql/                     00_landing, 10_tables, 20_loaders, 30_policies, 40_suggestions, README
  report/usage.md          which tables are active, dormant or empty
  report/verify.md         the last verification
```

The SQL files can be run in three ways: pasted into the SQL editor of your project, with `psql`, or
as a migration (`schema --migrations <dir>` writes files 00 to 20 as one migration file).
`30_policies.sql` and `40_suggestions.sql` are comments for you to read, edit and enable.

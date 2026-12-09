# Safety and privacy

What the tool reads, writes and sends, command by command. The code is short and has no
dependencies at run time; you can check all of this.

## In one paragraph

base44-exit reads from Base44 and never writes to it. It has no telemetry and contacts nothing
except your Base44 app, the hosts your files are stored on (listed in the table below) and your
Supabase project. Secrets come from the
environment or from `.env`, and are never written to the config file, the manifest, a report, a log
or an error message.

## Command by command

| Command | Reads | Writes | Network |
|---|---|---|---|
| `scan` | Your exported code | A report folder | None. With `--app-id`, one request to Base44 for the entity list |
| `demo` | The sample app in this package | A temporary folder | None: it talks to a stand-in on your own machine |
| `init` | — | `base44-exit.config.json`, `.env.example`, lines in `.gitignore` | None |
| `door` | Your entity definitions | One function file in your exported code; the key in `.env` | None |
| `pull` | Base44, through the door or the Apps API | The export folder | Base44 only |
| `files` | The export folder | Files in the export folder | Base44's file hosts only |
| `schema` | The export folder | SQL files and a usage report | None |
| `push` | The export folder | Your Supabase project | Supabase only |
| `verify` | Everything above | A report | Base44 and Supabase, for counts |

## Secrets

- Read from the environment, or from `.env` in the folder you run in. A variable that is already
  set is never overridden by the file; an empty one is filled; if a name appears twice in the file,
  the last line wins.
- `base44-exit.config.json` never holds a secret. It is safe to commit.
- `init` adds `.env` and the export folder to `.gitignore`, and writes `.env.example` with the
  names and no values. It replaces nothing that is already there: an existing `.env.example` only
  gets the names it lacks, and an existing config file is kept unless you pass `--force`.
- The door key is shown once only if you ask for it with `door --no-env`; otherwise it goes to
  `.env` unseen.
- The Supabase secret key bypasses every access rule in your database. Use it on your machine, for
  the migration, and nowhere else.

## The door

- Read-only by construction: the generated file contains no create, update or delete.
- Answers only to a caller with the key, compared in constant time, and only for the entities
  listed in it. The key must be at least 24 characters; the generated one is longer.
- Sends values of secret-looking fields as `"[redacted]"` unless you pass `--no-redact`.
- The tool never follows a redirect from the door, so the key cannot be passed to another host.
- Remove the function and the secret when you are done.

## The export folder

It holds your users' personal data in plain files.

- `pull` refuses to write it inside a git repository that does not ignore it.
- Keep it on an encrypted disk. Do not put it in a shared drive, a chat or an issue.
- When you report a bug, send the output with `--json` and the manifest's structure, never a data
  file.
- Delete it when your data rules say so.

## With an AI agent

The skill tells the agent the same rules: Base44 is read-only, secrets are never pasted into the
conversation, the export folder is never read aloud. You stay responsible for what you approve. An
agent that works in the export folder can see the data in it; that is a decision about your agent
provider, and it is yours.

## What it cannot promise

- `verify` compares **counts**, not every value of every record. Equal counts are strong evidence
  that nothing was lost, not a proof that nothing was altered.
- Generated access policies are a starting point and are written as comments
  ([access rules](access-rules.md)). Whether your new database is safe depends on the policies you
  enable and test.
- This is an independent project, not affiliated with Base44, which can change its API at any
  time. What the tool relies on was read on 8 December 2026.

Found a security problem? See `SECURITY.md` at the root of the repository.

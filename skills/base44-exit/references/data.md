<!-- Generated from docs/data.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->

# Data: copying every record out

What is said here about Base44 was read in its documentation and SDK on 8 December 2026.

## Two ways in

| | The door | The Apps API |
|---|---|---|
| What it is | A read-only backend function you add to your own app | Base44's own API, with a personal access token |
| Sees | Every record: it reads as the service role | Only what the token's user may read |
| Needs | Adding one function and one secret, and publishing | An app id and a token |
| Use it for | The real copy | A first look, or an app with no read rules |

Counts and copies taken through the API come out short on any entity with a read rule, and nothing
tells you. Use the door for anything you will rely on.

## The door

```bash
npx base44-exit door ./my-app
```

This writes one file, `base44/functions/exportEntities/entry.ts`, into your exported project, and
saves a new random key in `.env` as `BASE44_EXIT_DOOR_KEY`. It changes nothing on Base44. Three
steps switch it on, and they are yours:

1. Add the function to the app: commit and push it if the app syncs with GitHub, deploy it with the
   Base44 CLI, or create a function called `exportEntities` in the editor and paste the file in.
2. In the app's settings, add a secret named `MIGRATION_API_KEY` with the key from `.env`.
3. Publish. The door answers at `https://<your-app-address>/functions/exportEntities`. Put that
   address in `.env` as `BASE44_EXIT_DOOR_URL`.

What the door does and does not do:

- It only reads. There is no write, update or delete in the file: read it, it is short.
- It serves only the entities listed in it, and only to a caller that sends the key.
- Values of fields whose name contains `password`, `passwd`, `secret`, `token`, `api key` or
  `private key` are sent as `"[redacted]"`. `--no-redact` switches that off; the manifest lists which
  fields were redacted.
- base44-exit never follows a redirect from the door, so the key cannot be sent to another address.

Remove the function and the secret when the migration is over.

## The copy

```bash
npx base44-exit pull
```

The export folder (`./base44-export` unless you say otherwise) gets one file per entity,
`data/<Entity>.jsonl`, with one record per line exactly as Base44 sent it, the entity's schema, and
a `manifest.json` that records what was copied, when, and how many.

- Records are read 1,000 at a time, three entities at once, with retries on server errors. One
  request to Base44 returns at most 5,000 records.
- After a full read, the tool asks Base44 for the entity's count and compares.
- NUL characters, which Postgres cannot store, are removed.
- Times on Base44 have no zone and are UTC; they are kept as they are in the file and turned into
  proper timestamps in the database.
- The folder holds personal data. `pull` refuses to write it inside a git repository that does not
  ignore it.

Through the Apps API the tool keeps to sixty requests a minute, under Base44's limit of about
seventy on the base plan.

## Later copies

`pull` again fetches only what changed since the newest record it holds, with a small overlap. Run
it as often as you like.

`pull --full` reads everything again. Only a full read can see that a record was **deleted** on
Base44: those are moved to `data/<Entity>.deleted.jsonl`, and `push` marks them in the database.

`--last-days Entity=N` limits one entity to the records changed in the last N days. It is meant for
log-like entities; the app this method comes from kept twelve months of one log and left the rest.

## Into the database

`base44-exit schema` generates the SQL, `base44-exit push` loads it:

- **The landing zone**, `public.base44_records`: one row per record, keyed by entity and Base44 id,
  holding the record as JSON with its created, updated, copied and deleted times. It is the raw
  truth, and it stays.
- **One typed table per entity**, filled from the landing zone by a loader that can be run again.
  Column types come from the schema and from the data itself; a field with no column of its own
  goes into `base44_extra`, so nothing is dropped.
- Loads are upserts of at most 500 rows: running `push` twice changes nothing.

These generated tables are a faithful first version, not the final design. Real foreign keys,
constraints and renamed columns come area by area ([the method](https://github.com/FilippoT19/base44-exit/blob/main/docs/method.md)), with the landing zone
as the source each time. `40_suggestions.sql` lists the links and constraints the data would allow.

## What the data will look like

Expect what years of a schemaless store leave behind: relations by email instead of by id,
references to records that no longer exist, duplicates (Base44 has no unique constraints),
placeholder values stored as data, numbers stored as text, HTML entities in text. The usage report
(`report/usage.md`) counts these per field, so you meet them before the loaders do.
[Gotchas](gotchas.md) has the list.

## Check

```bash
npx base44-exit verify
```

It counts every entity on Base44, in the folder, in the landing zone and in the table, and exits
with an error when two sides differ.

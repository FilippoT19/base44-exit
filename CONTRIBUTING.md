# Contributing

Thank you for helping. The most useful things, in order:

1. **Tell us how it went on a real app.** What worked, what did not, which version of Base44's SDK
   your export used. An issue is enough.
2. **Report an export the scanner does not understand.** There is an issue template for it. Send
   the folder structure and the output of `base44-exit scan --json`, never the code itself if it is
   not yours to share.
3. **Correct the playbook.** Base44 changes. If a page is out of date, say what you saw and when.
4. **Fix a bug or add a feature.** Open an issue first for anything larger than a small fix.

## One rule above the others

**No real data and no real names, anywhere.** Not in an issue, not in a test, not in a commit. No
record from a real app, no customer name, no email address, no key, no app address. Describe the
shape of the data ("a text field that holds a date") and invent the values. The sample app in
`examples/` is invented from start to end, and tests use only that.

## Setting up

Node 20 or later.

```bash
git clone https://github.com/FilippoT19/base44-exit.git
cd base44-exit
npm ci
npm test
```

`npm ci` installs one development dependency, PGlite, which runs the generated SQL in a real
Postgres engine during the tests. The tool itself has no dependencies, and it must stay that way.

```bash
node scripts/test.mjs pull           # only the test files whose name contains "pull"
node bin/base44-exit.mjs demo        # the whole journey on the sample app
```

## How the code is laid out

| Folder | What is in it |
|---|---|
| `bin/` | The entry point |
| `src/cli/` | One file per command, and the table of commands and options |
| `src/core/` | Arguments, config, output, HTTP, small helpers |
| `src/scan/` | Reading an exported project |
| `src/sources/` | The door, the Apps API, copying records and files |
| `src/schema/` | Profiling the data and generating SQL |
| `src/targets/` | Supabase: loading and verifying |
| `examples/` | The sample app, and a stand-in for Base44 that serves it |
| `test/` | Tests, with a stand-in for Supabase's API |
| `docs/`, `templates/`, `skills/` | The playbook, the templates, the agent skill |

## Before you open a pull request

- **A test first.** Write the test, watch it fail, then make it pass. A bug fix comes with the test
  that reproduces the bug.
- `npm test` passes.
- If you changed a command or an option: `node scripts/gen-command-docs.mjs`.
- If you changed a page under `docs/` that the skill uses: `node scripts/sync-skill-references.mjs`.
- If you changed what `scan` or `verify` print: `node scripts/render-terminal-svg.mjs`.
- No new dependency at run time.
- Nothing that writes to Base44.
- Output for people is plain and short; every command keeps `--json` and `--help`.

## Writing for the playbook

Say what happened and what to do. Give the date for anything about Base44. Leave out promises the
tool cannot keep; a test checks for a few of them.

## Licence

By contributing you agree that your work is released under the MIT licence of this repository.

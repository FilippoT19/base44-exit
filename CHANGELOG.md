# Changelog

## 0.1.1

- On a terminal, a line printed while another entity's progress line was showing ran into it
  ("4 records✓ Coupon"). Every line now starts on a cleared line.

## 0.1.0

The first release.

- `scan`: what an exported Base44 project is made of, what still depends on Base44, and what
  replaces each part. Terminal summary, Markdown, HTML and JSON.
- `door`: the read-only export function to add to your own app, with its key.
- `pull`: every record and user into a local folder, through the door or the Apps API. Later runs
  fetch only what changed; `--full` notices deletions.
- `files`: every file the records point to, with checksums, resumable.
- `schema`: Postgres tables with typed columns, a landing zone, loaders that can be run again,
  draft row-level-security policies as comments, suggested links and constraints, and a usage
  report.
- `push`: loads records, files and password-less accounts into Supabase.
- `verify`: the same count on Base44, in the folder, in the landing zone and in the tables.
- `demo`: all of the above on a sample app, on your own machine.
- A skill for AI coding agents, a playbook and templates.

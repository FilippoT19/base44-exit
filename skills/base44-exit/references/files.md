<!-- Generated from docs/files.md by scripts/sync-skill-references.mjs. Edit that file, not this one. -->

# Files: copying what the records point to

A record on Base44 does not hold a file; it holds the address of one on Base44's hosts. When the
app is gone, those addresses are gone. What is said here about Base44 was read on 8 December 2026.

## Download

```bash
base44-exit files
```

Run it after `pull`. It reads every record in the export folder, finds every web address, and
sorts them into three groups, which it prints:

| Group | What happens |
|---|---|
| Files on Base44 | Downloaded into `files/` in the export folder |
| Other Base44 addresses | Listed for you to look at; `--match <pattern>` adds them to the files if they are files |
| Outside hosts | Left alone: they do not disappear with Base44 |

- A file already downloaded is not downloaded again, so the command can be stopped and resumed.
- Files over 50 MB are skipped and listed; raise the limit with `--max-file-mb`.
- `--max-total-mb` stops a run after that much; the command then exits with an error so that a
  script does not take a partial copy for a whole one.
- Each file is recorded in `files.jsonl` with its size, type and checksum, and `file-refs.jsonl`
  says which record uses which file.
- Failed downloads are listed with the reason; `--retry-errors` tries them again.

In the app this method comes from, 6,169 of 6,170 files were copied, about 2 GB. The one left out
was a 73 MB image over the size limit.

## Private files

Files uploaded with `UploadPrivateFile` have no public address. The record holds a `file_uri`, and
reading the file needs a signed address made from it inside Base44. The tool cannot fetch these. It
reports which fields look like they hold them; fetch them with a small function inside Base44
before you leave, and put them in a private bucket.

## Upload

```bash
base44-exit push --files
```

This creates a public storage bucket in your Supabase project (`base44-files` unless you pass
`--bucket`), uploads every downloaded file, and records old and new address in the database. The
loaders then write the **new** address into the typed tables wherever the old one stood; the
landing zone keeps the original.

- Uploading again skips what is already there.
- `--private-bucket` makes the bucket private and leaves the addresses in the data as they were:
  your code then hands out signed addresses. `public.base44_files` maps each old address to its
  path in the bucket.
- A bucket that already exists is never changed. If it is public and you asked for a private one
  (or the other way round), `push` stops before uploading anything and says so.

## Afterwards

Search the new code and the data for `base44` once more before the cutover. Addresses also hide in
rich text, in email templates and in settings. The scan report lists the ones written into the
code.

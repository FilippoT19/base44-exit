# Security

This tool handles the full contents of an app's database, including personal data, and two
powerful keys: the door key and the Supabase secret key. Reports about it are taken seriously.

## Reporting a problem

Report it privately, through GitHub:
<https://github.com/FilippoT19/base44-exit/security/advisories/new>

Please do not open a public issue for a security problem.

Say what you found, how to reproduce it with the sample app, and what an attacker could do with
it. **Never attach real data**, a real key, or the address of a real app: the sample app in
`examples/` is enough to show nearly everything.

You will get an answer within a week. A fix is released before the details are published, and you
are credited unless you prefer not to be.

## What counts

- A way for the door to answer without the key, to serve an entity that is not in its list, or to
  write anything.
- A secret that ends up in output, a report, a log, an error message, the config file or the
  manifest.
- A way to make the tool send a key or data to an address the user did not give.
- A way for the contents of an export or of an exported project to run code or to write outside
  the folders the tool was given (for example through a crafted archive or file name).
- Generated SQL that opens a table to users who should not see it, or that can be made to run
  something else through crafted entity or field names.

## What does not

- Policies you switched on without reading them. They are generated as comments for that reason.
- The security of Base44 or of Supabase themselves: report those to them.

## Supported versions

The latest release.

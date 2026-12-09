## What this changes

<!-- One or two sentences. Link the issue if there is one. -->

## How it was checked

<!-- The test that failed before and passes now, or what you ran. -->

## Before merging

- [ ] A test covers the change, and `npm test` passes
- [ ] No real data, real names, keys or app addresses anywhere in the change
- [ ] No new dependency at run time, and nothing that writes to Base44
- [ ] Generated files are up to date where they apply: `node scripts/gen-command-docs.mjs`,
      `node scripts/sync-skill-references.mjs`, `node scripts/render-terminal-svg.mjs`

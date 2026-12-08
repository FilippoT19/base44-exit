#!/usr/bin/env node
const major = Number(process.versions.node.split('.')[0]);
if (major < 20) {
  console.error(`base44-exit needs Node 20 or later. This is Node ${process.versions.node}.`);
  process.exit(1);
}

// Piping into `head` closes the pipe early; that is not an error worth a stack trace.
process.stdout.on('error', (err) => {
  if (err && err.code === 'EPIPE') process.exit(0);
  throw err;
});

const { main } = await import('../src/cli/main.mjs');
process.exitCode = await main(process.argv.slice(2));

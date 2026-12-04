#!/usr/bin/env node
import { run } from "./cli.js";

// A refused store home is a user-facing condition, not a crash: print one
// actionable line instead of a Node stack trace.
try {
  await run(process.argv.slice(2));
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err);
  process.stderr.write(`f: ${msg}\n`);
  process.exit(1);
}

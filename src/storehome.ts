import { resolveStoreHome, accountHome } from "./config.js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `f store home` — which store this run uses, and WHO SAID SO.
 *
 * Core, not a uck, because it is the only way to answer the question the store
 * home raises BEFORE the store is loaded: `env -u HOME f ...` is widely used as
 * a "there is no store here" probe and it is wrong — the account entry still
 * resolves (see config.ts). A uck could not answer that question at all: the
 * uck loader is the very thing a broken store home breaks.
 *
 * Output is one line: the store path, then the source in brackets. Printed to
 * stdout so `f store home` is greppable; the account store line goes to stderr
 * so a caller that only wants the path is not disturbed.
 */
export function storeHome(): string {
  const { path, source } = resolveStoreHome();
  const acct = accountHome();
  const acctStore = join(acct, ".f");
  if (acctStore !== path && existsSync(join(acctStore, "f.config.json"))) {
    console.error(`f: account store ${acctStore} [passwd] exists and is not this store`);
  }
  const seeded = existsSync(join(path, "f.config.json")) ? "store" : "no store yet";
  return `${path}  [${source}] ${seeded}\n`;
}

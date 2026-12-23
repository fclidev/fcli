import { resolveStoreHome, accountHome } from "./config.js";
import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * `f store home` — which store this run uses, and WHO NAMED IT.
 *
 * Core, not a uck, because it is the only way to answer that question BEFORE the
 * store is consulted — which is exactly when it gets asked. `env -u HOME f ...`
 * is widely used as a "there is no store here" probe and it is not one: with HOME
 * removed the account passwd entry still resolves, so the run silently uses a
 * real store (fcli#13 C1, measured: `env -u HOME -u USER -u LOGNAME` resolves
 * /root/.f on a box where that is the populated store). The honest answer to
 * "which store am I using" is the path AND who picked it, printed before any
 * store state can interfere.
 *
 * It also has to work when the store is broken or empty, which a uck could never
 * do: the uck loader is the very thing a wrong store home breaks.
 *
 * Output is one line on stdout so it is greppable:
 *
 *     <store path>  [<source>] <state>
 *
 * <source> is F_HOME, HOME, passwd (HOME unset or empty) or HOME+opt-in; <state>
 * is "store", "no store yet", or "no store; seeding disabled (F_HOME_OPT_IN=1)".
 * When the store is not the account store and an account store exists, that fact
 * goes to stderr — a caller that only wants the path is not disturbed.
 */
export function storeHome(): string {
  const { path, source } = resolveStoreHome();
  const acctStore = join(accountHome(), ".f");
  if (acctStore !== path && existsSync(join(acctStore, "f.config.json"))) {
    console.error(`f: account store ${acctStore} [passwd] exists and is not this store`);
  }
  const seeded = existsSync(join(path, "f.config.json"));
  const state = seeded
    ? "store"
    : process.env.F_HOME_OPT_IN === "1"
      ? "no store; seeding disabled (F_HOME_OPT_IN=1)"
      : "no store yet";
  return `${path}  [${source}] ${state}\n`;
}

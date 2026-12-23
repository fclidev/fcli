import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import * as os from "node:os";
import { join, isAbsolute } from "node:path";
import type { FConfig, UckSource } from "./types.js";

/**
 * The default ucks source, seeded into the global config on first install.
 * An npm package: `f` installs it into the store like any other source and
 * loads the ucks from its dist/ via manifest.json. Override with
 * F_UCKS_REPO to a git URL (or the package name of another npm source) —
 * the git flow (clone / reset --hard on `f up`) is unchanged.
 */
export const DEFAULTS_REPO =
  process.env.F_UCKS_REPO ?? "@fcli.dev/ucks";

/**
 * The account home for the numeric uid, WITHOUT consulting $HOME: the passwd
 * entry (matched by uid, then by name), falling back to os.homedir().
 *
 * Measured in the worker image (uid 0, `root:x:0:0:root:/root:...`, USER and
 * LOGNAME absent from the environment) and re-measured on the dev box (uid
 * 1000, `kenny:x:1000:1000::/home/kenny:...`): with HOME, USER and LOGNAME all
 * removed `os.homedir()` still returns the account home, and with HOME
 * set-but-EMPTY `os.homedir()` returns "" while `os.userInfo().username` still
 * names the account and its passwd entry still names a home. The account home is
 * knowable in exactly the cases where $HOME is not, which is why the store never
 * has to guess -- and why a missing $HOME can be reported instead of feared.
 */
export function accountHome(): string {
  let uid = "";
  let name = "";
  try { uid = String(process.getuid ? process.getuid() : ""); } catch { uid = ""; }
  try { name = os.userInfo().username; } catch { name = ""; }
  try {
    const text = readFileSync("/etc/passwd", "utf8");
    for (const line of text.split("\n")) {
      const f = line.split(":");
      if (f.length < 6) continue;
      if ((uid !== "" && f[2] === uid) || (name !== "" && f[0] === name)) {
        if (f[5] && isAbsolute(f[5])) return f[5];
      }
    }
  } catch { /* no readable passwd: fall through to os.homedir() */ }
  return os.homedir();
}

/**
 * Where the store lives, and WHO SAID SO -- the source is part of the answer,
 * because the absence of an answer is what fcli#13 is about.
 *
 * The rule, in priority order:
 *
 * 1. `F_HOME` (non-empty) wins verbatim. A set-but-EMPTY F_HOME is no override
 *    at all: an empty override would re-scope the store exactly as a relative one
 *    did, and the empty-string-is-absent reading is what `HOME=` gets below.
 * 2. An ABSOLUTE `HOME` wins, even when it names a directory holding no store.
 *    HOME is authoritative; seeding there is legal but must be announced (see
 *    ensureGlobalConfig), because a fresh store three directories away from a
 *    populated one reads as "nothing is installed".
 * 3. `HOME` UNSET or EMPTY: by default the run is a NO-STORE run, and it SAYS SO
 *    (see F_HOME_OPT_IN). It is never silently resolved to the account store.
 * 4. With `F_HOME_OPT_IN=1`, an unset/empty HOME resolves to the ACCOUNT home
 *    (passwd, then os.homedir()) and says so with the `HOME+opt-in` source.
 *
 * Why (3) rather than "just resolve it": `env -u HOME f ...` is the fleet's
 * canonical "there is no store here" probe. Under the old rule it was not one --
 * it silently selected the real account store, so every refusal path in fHome()
 * was unreachable through the one invocation used to test for refusal, and a
 * worker's "no store here" conclusion was an artifact of the probe, not of the
 * machine. A caller that genuinely wants the account store when HOME is unset
 * opts in explicitly; a caller that wants nothing gets a visible no-store state
 * instead of a plausible-looking store it never asked for.
 *
 * What does NOT change: a relative HOME is still refused outright (it would put
 * the store in the cwd, which the project-config walk then re-loads forever), and
 * a store is never written into the cwd.
 */
export function resolveStoreHome(): { path: string; source: string } {
  // Validate HOME before anything else. A relative HOME makes the store resolve
  // inside the current directory -- seeding config into a repo or into `/`,
  // where the project-config walk then re-loads it on every later run underneath
  // it, which looks exactly like "the store lost all its ucks".
  const home = process.env.HOME;
  if (home !== undefined && home !== "" && !isAbsolute(home)) {
    throw new Error(
      `refusing to use relative HOME (${JSON.stringify(home)}): the f store would resolve inside the current directory. ` +
        `Set HOME to an absolute path, or use F_HOME to name the store explicitly.`,
    );
  }

  // F_HOME is the documented override, and it is subject to the same rule: a
  // relative F_HOME would put the store in the cwd, which is the very thing this
  // function exists to prevent. An override is not exempt.
  const override = process.env.F_HOME;
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) {
      throw new Error(`F_HOME must be an absolute path, got ${JSON.stringify(override)}`);
    }
    return { path: join(override, ".f"), source: "F_HOME" };
  }

  if (home && isAbsolute(home)) return { path: join(home, ".f"), source: "HOME" };

  // HOME names nothing: unset or empty. Both used to fall through to
  // os.homedir(), which resolves the passwd entry -- so the probe that meant
  // "no store" got the real store. Opt in, or run with no store.
  if (process.env.F_HOME_OPT_IN !== "1") {
    throw new Error(
      `${NO_STORE_MARKER} HOME is ${home === "" ? "set but empty" : "unset"}, and f will not guess one. ` +
        `Set F_HOME=/abs/path to name a store, HOME to an absolute path to use <home>/.f, or ` +
        `F_HOME_OPT_IN=1 to resolve the account home (${accountHome()} [passwd]) for this run.`,
    );
  }
  const acct = accountHome();
  if (!acct || !isAbsolute(acct)) {
    throw new Error(
      `cannot resolve an absolute home directory for the f store (HOME=${JSON.stringify(home)}, ` +
        `account home=${JSON.stringify(acct)}); set F_HOME to an absolute path`,
    );
  }
  return { path: join(acct, ".f"), source: "HOME+opt-in" };
}

/** The store home, for callers that do not care who named it. */
export function fHome(): string {
  return resolveStoreHome().path;
}

/**
 * The marker on the message that means "nothing named a store" -- the legitimate
 * state, whose remedy is `F_HOME_OPT_IN=1`. Exported so dispatch in cli.ts can
 * tell that apart from a home that WAS named and cannot be used, without keeping a
 * second copy of the resolution rule to fall out of step with this one.
 */
export const NO_STORE_MARKER = "no store home:";

/**
 * Why this run has no usable store home, or null when it does. Two kinds of answer
 * and callers must not merge them (see NO_STORE_MARKER): a home that was never
 * named is a state you can opt into, a home that was named and cannot be trusted is
 * a broken environment.
 */
export function noStoreHomeReason(): string | null {
  try {
    resolveStoreHome();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Global config path: ~/.f/f.config.json (throws when there is no store home). */
export function globalConfigPath(): string {
  return join(fHome(), "f.config.json");
}

/** Project config path: nearest f.config.json from cwd walking up */
export function projectConfigPath(): string | null {
  let dir = process.cwd();
  for (let i = 0; i < 6; i++) {
    const p = join(dir, "f.config.json");
    if (existsSync(p)) return p;
    dir = join(dir, "..");
  }
  return null;
}

/** Read a config file, or null if absent/invalid. */
export function readConfigFile(path: string): FConfig | null {
  if (!existsSync(path)) return null;
  try {
    const raw = JSON.parse(readFileSync(path, "utf8"));
    // Accept both new "ucks" and legacy "extensions" keys.
    const sources = raw.ucks ?? raw.extensions ?? [];
    if (!Array.isArray(sources)) return null;
    return { ucks: sources };
  } catch (e) {
    console.error(`f: invalid config at ${path}: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

/**
 * First install: if the global config doesn't exist, seed it with the defaults
 * source as a source. Idempotent — never clobbers an existing config.
 *
 * A seed that CREATES a store is a visible event, not a silent one (fcli#13 C2).
 * The measured bug: `HOME=/tmp/scratch f --version` exited 0 with 0 bytes of
 * stderr and left a near-empty store behind, on a box where a populated store
 * already existed elsewhere. Two workers, one with the account HOME and one with
 * any other absolute HOME, then ran against two valid stores and neither was
 * told; "0 ucks" read as "nothing installed". HOME stays authoritative -- this
 * announces the seed and names the alternative, it does not re-point the store.
 *
 * A no-store run (HOME unset/empty, no F_HOME) never gets here: core skips
 * seeding entirely, so nothing is created anywhere. That is the state the
 * `env -u HOME` probe thought it was asking for; here it is real and named.
 */
export function ensureGlobalConfig(): void {
  const { path, source } = resolveStoreHome();
  const p = join(path, "f.config.json");
  if (existsSync(p)) return;
  try {
    if (source === "HOME" || source === "F_HOME") {
      const acctStore = join(accountHome(), ".f", "f.config.json");
      if (acctStore !== p && existsSync(acctStore)) {
        console.error(
          `f: seeding a fresh store at ${join(path, "")} while the account store ${acctStore} exists; ` +
            `pass F_HOME=${join(accountHome(), ".f")} (or unset HOME) to use the account store instead`,
        );
      }
    }
    mkdirSync(path, { recursive: true });
    const seed: FConfig = { ucks: [DEFAULTS_REPO] };
    writeFileSync(p, JSON.stringify(seed, null, 2) + "\n");
  } catch (e) {
    console.error(`f: could not seed ${p}: ${e instanceof Error ? e.message : e}`);
  }
}

/**
 * Migrate existing installs: a global config seeded with the old git defaults
 * repo is rewritten to the npm source. Only the exact string we used to seed
 * is touched, so a user who pointed F_UCKS_REPO elsewhere (or edited the URL)
 * is left alone. Idempotent — once migrated the string no longer matches.
 */
const LEGACY_DEFAULTS_REPO = "https://github.com/fclidev/fcli-ucks.git";
export function migrateLegacyDefaults(): void {
  const p = globalConfigPath();
  if (!existsSync(p)) return;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return; // invalid config: leave it for readConfig to complain about
  }
  const sources = (raw as { ucks?: unknown; extensions?: unknown }).ucks ??
    (raw as { extensions?: unknown }).extensions;
  if (!Array.isArray(sources)) return;
  const idx = sources.indexOf(LEGACY_DEFAULTS_REPO);
  if (idx === -1) return;
  sources[idx] = DEFAULTS_REPO;
  try {
    writeFileSync(p, JSON.stringify(raw, null, 2) + "\n");
    console.error(`f: ucks source migrated: ${LEGACY_DEFAULTS_REPO} → ${DEFAULTS_REPO}`);
  } catch {
    /* read-only config: the old source still works (it's just git) */
  }
}

/** Combined sources: global config first (defaults baseline), then project. */
export function allSources(): UckSource[] {
  const out: UckSource[] = [];
  const g = readConfigFile(globalConfigPath());
  if (g) out.push(...g.ucks);
  const pc = projectConfigPath();
  if (pc) {
    const p = readConfigFile(pc);
    if (p) out.push(...p.ucks);
  }
  return out;
}

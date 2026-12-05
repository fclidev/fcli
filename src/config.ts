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
 * LOGNAME absent from the environment): with HOME, USER and LOGNAME all removed
 * `os.homedir()` still returns "/root", and with HOME set-but-EMPTY
 * `os.homedir()` returns "" while `os.userInfo().username` still returns
 * "root". The account home is knowable in exactly the cases where $HOME is not,
 * which is why the store never has to guess.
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
 * Where the store lives, and WHO SAID SO. The source is part of the answer
 * ("F_HOME", "HOME", "passwd", or "HOME+passwd" for a set-but-empty HOME
 * resolved through the account entry).
 *
 * Why: `env -u HOME f ...` is the fleet's canonical "there is no store here"
 * probe, and it cannot be one. With HOME removed the account home is still
 * resolvable from the passwd entry, so the run silently uses a real store —
 * measured: `env -u HOME -u USER -u LOGNAME` resolves /root/.f, which exists and
 * is the populated store. The honest answer to "which store am I using" is to
 * state the path AND the source, which is what `f store home` prints.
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
        `Set HOME to an absolute path, or unset it to fall back to the account home directory.`,
    );
  }

  // F_HOME is the documented override, and it is subject to the same rule: a
  // relative F_HOME would put the store in the cwd, which is the very thing this
  // function exists to prevent. An override is not exempt. A set-but-EMPTY
  // F_HOME is no override at all, and must not smuggle the store back into the
  // cwd as the relative one did.
  const override = process.env.F_HOME;
  if (override !== undefined && override !== "") {
    if (!isAbsolute(override)) {
      throw new Error(`F_HOME must be an absolute path, got ${JSON.stringify(override)}`);
    }
    return { path: join(override, ".f"), source: "F_HOME" };
  }

  // An absolute HOME is authoritative: it wins even when it names a directory
  // that holds no store. ensureGlobalConfig() says out loud when it is about to
  // seed a fresh store somewhere a populated account store also exists, so a
  // "0 ucks" run is never silently mistaken for "nothing installed".
  if (home && isAbsolute(home)) return { path: join(home, ".f"), source: "HOME" };

  // No usable HOME -- unset, or set-but-EMPTY. Both resolve through the ACCOUNT
  // entry, which is what os.homedir() already does for the unset case (measured
  // above). The empty case used to be a refusal on the theory that falling
  // through to os.homedir() was "luck, not a contract"; the measurement says the
  // passwd entry answers even when HOME="" and os.homedir()="", so the refusal
  // threw away an available answer and made `HOME= f ...` and `env -u HOME f ...`
  // disagree about the same machine for no reason.
  const acct = accountHome();
  if (!acct || !isAbsolute(acct)) {
    throw new Error(
      `cannot resolve an absolute home directory for the f store (HOME=${JSON.stringify(home)}, ` +
        `account home=${JSON.stringify(acct)}); set HOME to an absolute path`,
    );
  }
  return { path: join(acct, ".f"), source: home === "" ? "HOME+passwd" : "passwd" };
}

/** The store home, for callers that do not care who named it. */
export function fHome(): string {
  return resolveStoreHome().path;
}

/** Global config path: ~/.f/f.config.json */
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
 * A fresh seed is a visible event, not a silent one. When the resolved store is
 * brand new AND the account home holds a populated store elsewhere, the caller
 * is about to see an empty uck set while a full store sits in another directory
 * (measured: HOME on a scratch dir with no `.f` while /root/.f is populated).
 * HOME stays authoritative -- this is a notice, not a re-point.
 */
export function ensureGlobalConfig(): void {
  const p = globalConfigPath();
  if (existsSync(p)) return;
  const { source } = resolveStoreHome();
  try {
    if (source === "HOME" || source === "F_HOME") {
      const acctStore = join(accountHome(), ".f", "f.config.json");
      if (acctStore !== p && existsSync(acctStore)) {
        console.error(
          `f: seeding a fresh store at ${join(fHome(), "")} while the account store ${acctStore} exists; ` +
            `pass F_HOME=${join(accountHome(), ".f")} (or drop HOME) to use the account store instead`,
        );
      }
    }
    mkdirSync(fHome(), { recursive: true });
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

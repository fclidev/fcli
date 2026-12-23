import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadStoreUcks,
  loadFromNodeModules,
  loadFromNodeModulesMaybe,
  sourceKind,
} from "./registry.js";
import {
  ensureGlobalConfig,
  migrateLegacyDefaults,
  allSources,
  noStoreHomeReason,
  NO_STORE_MARKER,
} from "./config.js";
import { storeHome } from "./storehome.js";
import { installSource, installedUcks } from "./store.js";
import { acquireStoreLock } from "./lock.js";
import { updateAll } from "./update.js";
import { helpNames } from "./help.js";
import { loadFailureMessage, type UckLoadFailure } from "./load_failure.js";
import { type Uck, type UckRunContext, CONTRACT_VERSION } from "./types.js";

const here = dirname(fileURLToPath(import.meta.url));

function getFVersion(): string {
  const candidates = [
    join(here, "..", "package.json"),
    join(here, "..", "..", "package.json"),
  ];
  for (const p of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(p, "utf8"));
      // f's own package is the one that exposes the `f` binary. Matching on
      // bin.f (rather than the name) keeps this correct across renames
      // (fcli -> @fcli.dev/f, etc.).
      const hasFbin =
        !!pkg.bin &&
        (typeof pkg.bin === "string" || Array.isArray(pkg.bin)
          ? pkg.bin.some((b: string) => b.includes("/f"))
          : "f" in (pkg.bin as Record<string, string>));
      if (hasFbin) return pkg.version;
    } catch {}
  }
  return "0.0.0";
}

export async function run(argv: string[]): Promise<void> {
  const fVersion = getFVersion();
  const [name, ...rest] = argv;

  // `f store home` is core, not a uck (see storehome.ts), and it is answered
  // BEFORE anything that could create or need a store. It is the only way to ask
  // "which store is this run using, and who named it" — the question `env -u HOME`
  // was wrongly used to ask, because the account passwd entry still resolves under
  // it (fcli#13 C1). It must answer against an empty, broken or absent store, so
  // nothing above it may depend on a store existing.
  if (name === "store" && rest[0] === "home") {
    process.stdout.write(storeHome());
    return;
  }

  // Three kinds of run need no store, and they are the ONLY ones allowed to skip
  // the guard below: `f --version` (it reads package.json), `f help` (a list of
  // nothing is a real answer as long as the reason is printed with it), and
  // `f store home` (answered above). Everything else is refused when no store home
  // resolved — HOME unset or empty with no F_HOME and no opt-in — and the refusal
  // touches no store: no seed, no lock, no install, no load. That is the state the
  // `env -u HOME` probe believed it was asking for; here it is real and it is
  // NAMED, instead of silently resolving the account store (fcli#13 C1).
  //
  // The list is an allow-list, and it has to stay one. The bug was structural
  // ordering, not a missing check: `ensureGlobalConfig()` was the FIRST statement in
  // run(), so whatever it could satisfy was settled before any guard could speak —
  // `f <anything>` created a store before the caller learned its environment could
  // not name one. A blocklist ("skip the guard for --version") reproduces that
  // exactly, because it leaves every other command to fall through into the seed.
  // So: handle the store-less commands here, and let the refusal below cover every
  // command that exists or is added later.
  //
  // A named-but-unusable home (`invalid`) is refused ahead of even these three:
  // it is a broken environment, not an absent store, and "no store" is the state
  // that carries an opt-in. Do not merge the two.
  const noStore = noStoreState();
  if (noStore.kind === "invalid") {
    console.error(`f: ${noStore.reason}`);
    process.exitCode = 1;
    return;
  }
  if (noStore.kind === "none") {
    if (name === "--version" || name === "-V") {
      console.log(fVersion);
      return;
    }
    if (!name || name === "help" || name === "--help" || name === "-h") {
      // An empty list ALONE would read as "nothing installed"; the fact is "there
      // is no store", so the reason rides along.
      console.log(helpNames([], fVersion));
      console.error(`f: ${noStore.reason}`);
      return;
    }
    console.error(`f: ${noStore.reason}`);
    process.exitCode = 1;
    return;
  }

  // First install: seed the global config with defaults (idempotent). Only reached
  // when a store home resolved, so a refused or store-less run cannot create one.
  ensureGlobalConfig();
  // Existing installs: point a legacy git defaults source at the npm package.
  migrateLegacyDefaults();

  // Populate the store from configured sources. Normal runs only fetch when the
  // store is empty (first install); `f up` forces re-fetch. Local ucks always
  // install (cheap, no network).
  const storeEmpty = installedUcks().length === 0;
  if (needsInstall(storeEmpty)) {
    const release = await acquireStoreLock();
    try {
      for (const src of allSources()) {
        const specifier = typeof src === "string" ? src : src.source;
        const local = looksLocal(specifier);
        const git = specifierIsGit(specifier);
        if (local || (storeEmpty && git)) {
          await installSource(src, false);
        }
      }
    } finally {
      release();
    }
  }

  // Load ucks from the store. Git and npm sources both install into store
  // buckets, so loadStoreUcks covers both; the legacy node_modules path (an
  // npm source resolved through require.resolve, for installs predating store
  // installs of npm sources) still runs after the store so its ucks shadow.
  const ucks: Record<string, Uck> = {};
  // Every configured uck that is present but did not register, keyed by name.
  // fcli#6: these used to vanish here and resurface as "unknown uck"; the map
  // is what lets dispatch tell "unloadable" from "never installed".
  const failed: Record<string, UckLoadFailure> = {};
  // Where each name currently comes from — for the shadowing warning (G9).
  const origin: Record<string, string> = {};
  // Shadow warnings are a config problem, not a per-call error: print once,
  // and only when a human is looking (TTY stderr). Piped output — the case
  // that matters for LLMs — stays clean.
  let shadowWarned = false;
  const shadowWarn = (msg: string) => {
    if (shadowWarned) return;
    shadowWarned = true;
    if (process.stderr.isTTY) console.error(`f: ${msg}`);
  };

  const store = await loadStoreUcks(fVersion);
  for (const u of store.ucks) {
    if (ucks[u.name])
      shadowWarn(`uck '${u.name}' shadowed (store) by a later source`);
    ucks[u.name] = u;
    origin[u.name] = "store";
    // A name that loads is no longer a failure, whichever bucket it broke in:
    // a later source providing the same uck IS the repair.
    delete failed[u.name];
  }
  for (const f of store.failures) failed[f.name] = f;
  for (const src of allSources()) {
    const specifier = typeof src === "string" ? src : src.source;
    if (sourceKind(specifier) !== "npm") continue;
    // Legacy npm sources (pre-store-install) live in a surrounding
    // node_modules; skip silently if they never resolved there.
    const nest: UckLoadFailure[] = [];
    const u = await loadFromNodeModulesMaybe(specifier, fVersion, nest);
    for (const uck of u) {
      if (ucks[uck.name])
        shadowWarn(`uck '${uck.name}' shadowed by npm:${specifier}`);
      ucks[uck.name] = uck; // later (project) sources override store/builtins
      origin[uck.name] = `npm:${specifier}`;
      delete failed[uck.name];
    }
    for (const f of nest) failed[f.name] = f;
  }

  if (!name || name === "help" || name === "--help" || name === "-h") {
    console.log(helpNames(Object.values(ucks), fVersion));
    // A list with holes in it must not read as a complete one.
    reportPartialStore(failed);
    return;
  }

  // `search` is a uck, not core: ranking is the part most likely to need
  // tuning, and a uck ships without an f release. Unlike `help` and `up` it does
  // not have to answer against an empty store — the empty store has nothing to
  // search — so it does not need core's guarantee.

  if (name === "--version" || name === "-V") {
    console.log(fVersion);
    reportPartialStore(failed);
    return;
  }

  if (name === "up") {
    // A git bucket is a cache (see updateAll): `f up` overwrites bucket-local work
    // without asking, and refuses only when a bucket holds commits no remote has.
    // --force now means "re-copy local sources too"; it used to mean "confirm the
    // destructive prompt anyway", and there is no prompt left to confirm.
    const force = rest.includes("--force") || rest.includes("-f");
    await updateAll({ force });
    return;
  }

  const uck: Uck | undefined = ucks[name];
  if (!uck) {
    // exitCode + return, never exit(): see the note at the bottom.
    //
    // fcli#6: "unknown uck" is the answer for a uck that was never installed.
    // If this name DID load and failed, saying "unknown" is a false statement
    // about the store — it is how three agents concluded a store had been
    // wiped when a uck was missing one `npm install`. The load failure already
    // went to stderr during the load pass above; here it becomes the answer to
    // the command that needed the uck, with the name, the cause and the fix.
    //
    // Exit 1 for EVERY kind here. You asked for this uck, you did not get it:
    // that is a failed run whatever the reason, and no uck's answer is being
    // denied because this branch only runs when the typed name has no uck. The
    // per-kind exit rule that used to be here looked useful and was a trap — it
    // assigned 0 in the register()/import case, which overwrote the exit code
    // core's run() catch had already set, so a uck that throws while printing
    // reported success (test/stdout-drain C5 measures exactly that).
    const failure = failed[name];
    if (failure) {
      console.error(loadFailureMessage(failure, name));
      process.exitCode = 1;
      return;
    }
    console.error(
      `f: unknown uck '${name}'. Run 'f' to list ucks, 'f search <query>' to look one up.`,
    );
    process.exitCode = 1;
    return;
  }

  // G8: core intercepts BARE help — `f <uck>` alone, or `f <uck> --help`/
  // `-h`/`help` with no other tokens — and prints uck.help (verbatim) >
  // uck.about. No such export? Fall through to the uck's own run() (every
  // current uck prints usage itself). Subcommand help (`f uck cmd --help`)
  // always goes to the uck.
  const helpToken = rest[0];
  const isBareHelp =
    rest.length === 0 ||
    (rest.length === 1 &&
      (helpToken === "--help" || helpToken === "-h" || helpToken === "help"));
  if (
    isBareHelp &&
    (typeof uck.help === "string" || typeof uck.about === "string")
  ) {
    console.log(
      `${name}  ${uck.desc ?? ""}\n\n${(uck.help ?? uck.about) as string}`,
    );
    return;
  }

  try {
    const uckList = Object.values(ucks).map((u) => ({
      name: u.name,
      desc: u.desc,
    }));
    const registry = ucks;
    const ctx: UckRunContext = {
      fVersion,
      contractVersion: CONTRACT_VERSION,
      ucks: uckList,
      self: name,
      // G4, resolved: `registry` is the sole peer accessor (CONTRACT.md N20).
      // `ctx.uck(name)` — 0.3.0's sugar over this same map — is deleted: it was
      // the subset of a lookup that is also unreachable below run(), and 5 of 6
      // in-tree call sites already used `registry`. Deleting the key fails loud
      // (`ctx.uck is not a function`) instead of silently degrading a peer read
      // to a socket fallback that reports "no-store" as "not configured".
      //
      // G11: `ucks`/`registry` live HERE and only here. register() gets neither
      // (see UckRegisterContext), so run() is the single place a uck can see a
      // peer — there is no earlier view to get wrong.
      registry,
    };
    // G3: a numeric return maps to process.exitCode; undefined → 0.
    const result = await uck.run(rest, uck.argv?.(rest) ?? { _: rest }, ctx);
    if (typeof result === "number" && result !== 0) process.exitCode = result;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`f: ${msg}`);
    process.exitCode = 1;
  }
}

/*
 * Why `process.exitCode` and never `process.exit(1)` on these two paths.
 *
 * process.exit() terminates immediately, and Node's stdout writes are queued
 * when stdout is not a TTY — the normal way f is invoked (an agent captures
 * output, `f x | head`). Anything already "written" can still be sitting in
 * libuv's buffer, so a uck that printed its answer and then threw had the
 * answer dropped. Measured on Linux 7.2 (pipes are synchronous since Linux
 * 2.6.35, so this kernel drains ~1 MB before it starts dropping) a piped
 * write() of ~640 KB lost 1,110 bytes to exit(1): the truncation is real but
 * environment-dependent, which means "was the reader draining at that instant"
 * decided how much of a printed secret survived — not a policy for secrets
 * (CONTRACT.md N17).
 *
 * exitCode also fixes a second, cheaper bug: the unknown-uck path discarded
 * everything written earlier in the same run (install/load output), because
 * exit() skips the drain entirely.
 *
 * Nothing here keeps the event loop alive — core holds no timers, servers or
 * child handles on these paths (the one timeout in update.ts is cleared when
 * its request settles) — so normal completion always follows. If that stops
 * being true, close the loop explicitly on return; do not reach for exit(),
 * which is what lost output in the first place.
 */

/**
 * One line on stderr when the uck list is missing entries, naming the count and
 * where to read the causes. The per-uck cause lines are already printed by the
 * loader; this is what turns "the list came back empty" into "N of them
 * failed", which is the reading that stops a missing dependency being filed as
 * a wiped store.
 */
function reportPartialStore(failed: Record<string, UckLoadFailure>): void {
  const names = Object.keys(failed);
  if (names.length === 0) return;
  console.error(
    `f: ${names.length} installed uck${names.length > 1 ? "s" : ""} failed to load (${names.join(", ")}) — not listed above; see the 'f: uck' lines on stderr for the cause of each`,
  );
}

/**
 * Classify this run's store home BEFORE anything can create or consult a store.
 * config.ts owns the rule and hands back the reason it gave, so there is no second
 * copy of the policy here to drift out of step with the code that decided it.
 *
 * `none` and `invalid` are two states and must stay two states. `none` (nothing
 * named a store) is legitimate and its reason carries the F_HOME_OPT_IN=1 opt-in;
 * `invalid` (a relative HOME or F_HOME) is a broken environment, gets no opt-in,
 * and is refused even by commands that need no store. Merging them would either
 * offer a way to get a store to someone whose environment is wrong, or hide the
 * opt-in from someone who legitimately has no store — the same class of mistake as
 * fcli#6 reporting an unloadable uck as an absent one.
 */
function noStoreState():
  | { kind: "ok" }
  | { kind: "invalid"; reason: string }
  | { kind: "none"; reason: string } {
  const reason = noStoreHomeReason();
  if (reason === null) return { kind: "ok" };
  return reason.startsWith(NO_STORE_MARKER)
    ? { kind: "none", reason }
    : { kind: "invalid", reason };
}

/** Does this run have anything to install? Avoids taking the lock when idle. */
function needsInstall(storeEmpty: boolean): boolean {
  if (storeEmpty) return true;
  return allSources().some((src) =>
    looksLocal(typeof src === "string" ? src : src.source),
  );
}

function looksLocal(s: string): boolean {
  return s.startsWith("./") || s.startsWith("../") || s.startsWith("/");
}
function specifierIsGit(s: string): boolean {
  return sourceKind(s) === "git";
}

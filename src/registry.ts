import { existsSync } from "node:fs";
import { dirname, join, resolve, isAbsolute } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { clampDesc, satisfiesMinF, CONTRACT_VERSION, type Uck, type UckRegisterContext, type UckModule, type UckSource } from "./types.js";
import { classifyLoadError, type UckLoadFailure } from "./load_failure.js";
import { installedUcks, resolvedUcks } from "./store.js";

const require = createRequire(import.meta.url);

/** Normalize a UckSource to a specifier string. */
export function normalizeSource(src: { source: string; ref?: string } | string): { label: string; specifier: string } {
  if (typeof src === "string") {
    return { label: src, specifier: src };
  }
  const ref = src.ref ? `#${src.ref}` : "";
  return { label: `${src.source}${ref}`, specifier: `${src.source}${ref}` };
}

/** Classify a specifier: local path, git, or npm. */
export function sourceKind(specifier: string): "local" | "git" | "npm" {
  // git FIRST. installGitSource clones any URL git itself accepts, and that
  // includes file:///…/repo.git — so file:// must be classified here, or it
  // falls through to npm resolution: "f: file:///…: not in node_modules
  // (run npm i file:///…)" for a git URL that git could clone happily. Same
  // reason for the other local transports git understands.
  if (/^(git\+|file):\/\//.test(specifier) || /^ssh:\/\//.test(specifier) || /^(https?|ftps?):\/\//.test(specifier)) return "git";
  if (specifier.startsWith("github:") || specifier.startsWith("git@")) return "git";
  if (isAbsolute(specifier) || specifier.startsWith("./") || specifier.startsWith("../")) return "local";
  return "npm";
}

/** Resolve a uck entry (a file URL string) to a dynamic-import URL. */
function toImportUrl(entry: string): string {
  if (entry.startsWith("file://")) return entry;
  const abs = isAbsolute(entry) ? entry : resolve(entry);
  return pathToFileURL(abs).href;
}

/** What one load pass produced: the ucks that loaded, and the ones that could not.
 *
 * The failures travel as a **value**, not only as console noise. fcli#6: a
 * skipped uck left no trace on the command that needed it, so "installed but
 * unloadable" was indistinguishable from "never installed" — and those two
 * states have completely different fixes. Dispatch reads `failures`; stderr is
 * for an operator watching a command that answered from elsewhere. */
export interface LoadResult {
  ucks: Uck[];
  failures: UckLoadFailure[];
}

/** Load every uck in the store, in stable load order. Later buckets shadow earlier ones.
 *
 * Load is one pass for discovery purposes: register() receives no view of its
 * peers at all (G11), so nothing here depends on load order any more. Order
 * still decides name shadowing (N9, last wins), which is the only remaining
 * reason it has to be stable. */
export async function loadStoreUcks(fVersion: string): Promise<LoadResult> {
  // Iterate the discovered entries directly, in load order. resolvedUcks() keys
  // by DIRECTORY basename, which is not the same thing as a registered uck name
  // (a local source is flattened, so its ucks sit at <store>/<uck>/ while the
  // label is the parent) — keying the loop by registered name makes that
  // mismatch a silent miss. Iterating entries keeps dir and name paired, which
  // is the invariant the loader actually needs.
  const ucks: Uck[] = [];
  const failures: UckLoadFailure[] = [];

  for (const entry of installedUcks()) {
    const indexPath = join(entry.dir, "index.js");
    if (!existsSync(indexPath)) continue;

    const loaded = await loadUckModule(indexPath, entry.name, fVersion, entry.bucket, failures);
    ucks.push(...loaded);
  }

  return { ucks, failures };
}

/**
 * Load a single uck module (index.js) and run its register().
 *
 * `bucket` names the store bucket (or npm specifier) the uck came from. It is
 * used in the name-collision warning (G9) and in a load failure's hint, which
 * has to say where the uck lives before the hint is runnable.
 *
 * `failures`, when supplied, collects every uck this call refused to load. A
 * refused uck is recorded there AND printed — printing is the warning f already
 * emitted (same wording), collecting is what lets `f <uck>` answer with more
 * than "unknown uck". Omit it (in-process callers, tests) and behaviour is
 * exactly what it was: print, return nothing.
 */
export async function loadUckModule(
  indexPath: string,
  self: string,
  fVersion: string,
  bucket: string | null,
  failures?: UckLoadFailure[],
): Promise<Uck[]> {
  const dir = dirname(indexPath);
  const record = (kind: UckLoadFailure["kind"], missing: string | null, reason: string) => {
    failures?.push({ name: self, bucket, dir, kind, missing, reason });
  };

  let mod: UckModule;
  try {
    const imported = await import(toImportUrl(indexPath));
    mod = imported.default ?? imported;
  } catch (e) {
    const { kind, missing, reason } = classifyLoadError(e);
    console.error(`f: uck '${self}': ${reason}`);
    record(kind, missing, reason);
    return [];
  }

  if (typeof mod.register !== "function") {
    const reason = "index.js must export register(ctx)";
    console.error(`f: uck '${self}': ${reason}`);
    // Nothing an install runs fixes this, and no module resolution was involved
    // — but it IS a configured uck missing from the registry, so it must not
    // read as "never installed" either.
    record("malformed", null, reason);
    return [];
  }

  // G11: register-time ctx carries identity + versioning ONLY. No `ucks`, no
  // `registry`: the v1 partial view was keyed on load order, which is not a
  // stability ucks are entitled to (npm sources merge after the whole store
  // pass, so store->npm visibility is impossible and npm->store is automatic).
  // Absent beats empty here because it fails loud — see UckRegisterContext.
  const ctx: UckRegisterContext = { fVersion, contractVersion: CONTRACT_VERSION, self };
  let newUcks: Uck[] | Uck;
  try {
    newUcks = mod.register(ctx);
  } catch (e) {
    const { reason } = classifyLoadError(e, "register");
    console.error(`f: uck '${self}': register() threw ${reason}`);
    record("register", null, `register() threw ${reason}`);
    return [];
  }

  if (!Array.isArray(newUcks)) newUcks = [newUcks];

  // G10: one uck per directory. A register() returning multiple objects is
  // ambiguous (ctx.self would be wrong for all but one), so core loads only
  // the first and warns. Contract: split multi-uck dirs into one dir each.
  if (newUcks.length > 1) {
    console.error(`f: uck dir '${self}' (${bucket}) registered ${newUcks.length} ucks; loading only '${newUcks[0].name}' — one uck per directory, split the rest into their own dirs`);
    newUcks = newUcks.slice(0, 1);
  }

  const out: Uck[] = [];
  for (const u of newUcks) {
    if (!u.name || typeof u.run !== "function") {
      const reason = "register() returned an invalid uck (needs name + run)";
      console.error(`f: uck '${self}' (${bucket}): ${reason}`);
      record("malformed", null, reason);
      continue;
    }
    // G2: desc is one line, capped. Clamp here so f help and ctx.ucks agree.
    u.desc = clampDesc(u.desc ?? "");
    // G1: version negotiation — warn once, still load.
    if (typeof u.minF === "string" && u.minF && !satisfiesMinF(fVersion, u.minF)) {
      console.error(`f: uck '${u.name}' needs f >= ${u.minF} (running ${fVersion}); it may not work`);
    }
    out.push(u);
  }
  return out;
}

/**
 * Load ucks from an npm/git source that is already installed in node_modules
 * (not in the store). Used for sources that resolve via the package system.
 */
export async function loadFromNodeModules(
  specifier: string,
  fVersion: string,
  failures?: UckLoadFailure[],
): Promise<Uck[]> {
  let resolved: string;
  try {
    resolved = require.resolve(specifier);
  } catch {
    console.error(`f: ${specifier}: not in node_modules (run npm i ${specifier})`);
    return [];
  }
  const name = specifier.includes("/") ? specifier.split("/").pop()! : specifier;
  return loadUckModule(resolved, name, fVersion, `npm:${specifier}`, failures);
}

/**
 * Like loadFromNodeModules, but silent when the specifier simply does not
 * resolve: npm sources now install into store buckets (so the package is NOT
 * in a surrounding node_modules by design), and the legacy node_modules path
 * should only fire for pre-store installs. Distinguishing "not installed
 * here" from "installed but broken" without a warning would require knowing
 * which; the caller only invokes this for npm sources, and a store bucket
 * already loaded the uck in that case, so silence is the right call.
 */
export async function loadFromNodeModulesMaybe(
  specifier: string,
  fVersion: string,
  failures?: UckLoadFailure[],
): Promise<Uck[]> {
  let resolved: string;
  try {
    resolved = require.resolve(specifier);
  } catch {
    return [];
  }
  const name = specifier.includes("/") ? specifier.split("/").pop()! : specifier;
  return loadUckModule(resolved, name, fVersion, `npm:${specifier}`, failures);
}

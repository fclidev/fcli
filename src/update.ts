import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { allSources } from "./config.js";
import {
  installSourceResult,
  installedRepos,
  sourceBucket,
} from "./store.js";
import { acquireStoreLock } from "./lock.js";
import type { UckSource } from "./types.js";

const CORE_PKG = "@fcli.dev/f";
const here = dirname(fileURLToPath(import.meta.url));

/** Read f's own installed version from the nearest package.json exposing the
 *  `f` binary (walks up from dist/, matching getFVersion's logic in cli.ts). */
export function coreVersion(): string {
  let dir = here;
  for (let i = 0; i < 6; i++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      const bin = pkg.bin;
      const hasFbin =
        !!bin &&
        (typeof bin === "string"
          ? bin.includes("/f")
          : Array.isArray(bin)
            ? bin.some((b: string) => b.includes("/f"))
            : "f" in (bin as Record<string, string>));
      if (hasFbin && pkg.version) return pkg.version;
    } catch {}
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "";
}

/** Query the registry for the published `latest` version. Best-effort: returns
 *  "" on any network/parse error so `f up` never fails because of a flaky check. */
async function latestVersion(): Promise<string> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(`https://registry.npmjs.org/${CORE_PKG}`, {
      headers: { accept: "application/vnd.npm.install-v1+json" },
      signal: ctrl.signal,
    });
    clearTimeout(t);
    if (!res.ok) return "";
    const j = (await res.json()) as { "dist-tags"?: { latest?: string } };
    return j?.["dist-tags"]?.latest ?? "";
  } catch {
    return "";
  }
}

function cmp(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Update the core `f` CLI (the global npm package) if a newer version is
 * published. This is what `f up` previously never did — it only reinstalled
 * ucks. Best-effort: a failure to check or install is reported, never fatal,
 * and the uck update still runs.
 */
export async function updateCore(): Promise<void> {
  const cur = coreVersion();
  const latest = await latestVersion();
  if (!latest) {
    console.error("f up: core: couldn't check npm for updates (offline?)");
    return;
  }
  if (!cur) {
    // Can't determine installed version — don't reinstall blindly.
    console.error(`f up: core: installed version unknown (latest ${latest})`);
    return;
  }
  if (cmp(cur, latest) >= 0) return; // up to date or ahead (local dev)
  console.error(`f up: core ${cur} -> ${latest}`);
  try {
    execSync(`npm install -g ${CORE_PKG}@${latest}`, {
      stdio: "inherit",
      timeout: 180_000,
    });
    console.error(`f up: core updated to ${latest}. Run 'f v' to confirm.`);
  } catch {
    console.error(
      `f up: core update failed. Install manually: npm i -g ${CORE_PKG}@latest`,
    );
  }
}

/**
 * `f up` — full update. Re-download every configured source into the store,
 * forcing overwrite so ucks pick up upstream changes. Local sources are
 * re-copied (force). Network failures are reported per-source, never fatal.
 *
 * A git bucket is a CACHE, not an editing surface — the invariant store.ts has
 * documented since it started refusing local sources that resolve inside the store
 * ("A store bucket is a cache, not an editing surface: install from a separate
 * clone instead"). So a refresh runs `git reset --hard` + `git clean -fdx` and may
 * discard edits made in the bucket. There is no prompt: an interactive-only yes/no
 * could not prevent that destruction anyway (those same commands remove untracked
 * files without asking anything), and off a TTY it deadlocked — see
 * assertNoOrphanWork() for the one case that does stop the run.
 */
export async function updateAll(
  opts: { force?: boolean; __noLockForTests?: boolean } = {}
): Promise<void> {
  // 1. Update the core CLI first (so any uck code that depends on newer core
  //    gets it before the store is refreshed).
  await updateCore();

  // 2. Refresh ucks from their sources.
  const sources = allSources();

  if (sources.length === 0) {
    console.error("f: no uck sources in any f.config.json");
    return;
  }

  // The cache invariant says a git bucket's local work is expendable; it says
  // nothing about a LOCAL source, whose bucket is a copy of a directory the operator
  // edits directly. So the one hard refusal below also decides how local sources are
  // installed: when the run may proceed, local sources install unforced, which skips
  // a present bucket instead of overwriting a copy that may be mid-edit.
  // installSource(force=false) skips a present local bucket (copyUckToStore returns
  // early), so the cost of `f uck new` is that the new uck is not in the store until
  // a plain `f up` runs; `--force` always installs forced.
  if (assertNoOrphanWork(sources)) {
    await runSources(sources, { ...opts, localForced: opts.force === true });
    return;
  }
  // Unreachable commits found: the reason is already printed, exitCode is set.
}

async function runSources(
  sources: UckSource[],
  opts: { __noLockForTests?: boolean; localForced?: boolean } = {}
): Promise<void> {
  let ok = 0;
  let unchanged = 0;
  let failed = 0;
  // One lock for the whole update, not one per source: f up is fetch + reset
  // --hard + clean across every bucket, and releasing between sources would let
  // another process clone or copy into a bucket mid-sequence.
  // The test hook exists so a test can demonstrate the corruption the lock
  // prevents; it is an option, not an env var, so no user configuration can
  // silently turn the lock off.
  const release = opts.__noLockForTests ? () => {} : await acquireStoreLock();
  try {
    for (const src of sources) {
      // Git sources ignore `force` (they reset --hard either way), so the flag only
      // ever meant anything for local and npm sources.
      const forced = opts.localForced === false ? false : true;
      const r = await installSourceResult(src, forced);
      if (r.failed) failed++;
      else if (r.changed) ok++;
      else unchanged++;
    }
  } finally {
    release();
  }

  const parts = [];
  if (ok) parts.push(`${ok} updated`);
  if (unchanged) parts.push(`${unchanged} unchanged`);
  if (failed) parts.push(`${failed} FAILED`);
  console.error(`f: update complete — ${parts.join(", ") || "nothing to do"}\n`);

  // A failed source must be visible to a script, not just to a human reading
  // stderr. Before this, a bucket whose fetch was rejected forever printed
  // `failed to install` and exited 0, so `f up && deploy` treated a broken
  // store as a refreshed one.
  //
  // exitCode, not exit(): see the note at the bottom of cli.ts — exit() skips
  // the stdout drain and can drop output already written.
  if (failed > 0) process.exitCode = 1;
}

/**
 * Refuse to overwrite commits that no remote has.
 *
 * Returns true when it is safe to proceed, false when the store must not be touched.
 * This replaces the old dirty-bucket check and its confirmation prompt, and the
 * replacement is far smaller for one reason: a store bucket is a cache (see
 * updateAll), so "did I leave an edit in here?" was the wrong question. It was also
 * unanswerable in practice. `f uck new` scaffolds UNTRACKED files, and untracked
 * files were dirt by that check's own definition, so scaffolding a uck made its
 * bucket permanently un-refreshable: every `f up` skipped it, `--force` could not
 * help because the prompt rejects non-TTY stdin (the abort line told you to pass the
 * flag you had just passed), and the run still reported "1 unchanged" as if the store
 * were current. The store served stale uck code indefinitely, silently.
 *
 * Uncommitted edits and untracked files are not checked at all: the refresh path
 * already runs `git reset --hard` + `git clean -fdx` (store.ts), and work you meant
 * to keep belongs in a clone, not in a cache.
 *
 * Unreachable commits are the exception because they are not a copy of anything. A
 * plain "ahead of upstream" count would NOT do: it reads only @{u}, and a bucket
 * whose origin moved or whose branch has no upstream reports nothing while holding
 * work that exists nowhere else. `--not --remotes` asks git the real question, over
 * every remote-tracking ref.
 */
function assertNoOrphanWork(sources: UckSource[]): boolean {
  const wanted = new Set(sources.map((src) => sourceBucket(src)));
  const stranded: string[] = [];
  for (const repo of installedRepos()) {
    if (!wanted.has(repo.bucket)) continue;
    let ahead = "";
    try {
      ahead = execSync("git log --oneline HEAD --not --remotes", {
        cwd: repo.dir,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      // Not a git repo, or a repo with no commits: nothing can be stranded in it.
      continue;
    }
    const n = ahead.trim() ? ahead.trim().split("\n").length : 0;
    if (n > 0) stranded.push(`${repo.bucket} (${n} unreachable commit(s))`);
  }
  if (stranded.length > 0) {
    console.error(
      `f up: these buckets have commits no remote has: ${stranded.join(", ")}\n` +
        `      push them, or move them into a clone: a store bucket is a cache and\n` +
        `      'f up' overwrites everything else in it without asking.`,
    );
    // exitCode + return, never throw/exit(): the reasoning is at the bottom of
    // cli.ts (a piped stdout can still be buffering when the process terminates),
    // and every other refusal in core reports and returns rather than rejecting.
    process.exitCode = 1;
    return false;
  }
  return true;
}


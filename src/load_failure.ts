/**
 * Why a configured uck refused to load — the one field of a load failure that
 * dispatch is allowed to reason about.
 *
 * fcli#6: a uck whose dependencies are missing was skipped at load and the
 * operator then got `f: unknown uck '<name>'` — the message for a uck that was
 * never installed. Three agents on the fleet concluded the store had been wiped
 * when the store was intact and one `npm install` was missing. The two states
 * have different fixes and the old output named neither, so the distinction is
 * now carried as a value instead of being reconstructed from prose (CONTRACT.md
 * N20: peers classify structurally, never by message text).
 */
export type UckFailureKind =
  /**
   * The module resolved and loaded; its register() threw or returned garbage.
   * Nothing about the environment can fix this — the uck's code is wrong.
   */
  | "register"
  /**
   * Importing index.js failed with MODULE_NOT_FOUND: index.js (or a dependency
   * it declares) is not resolvable. This is the state that used to masquerade
   * as a missing uck, and the one an `npm install` actually repairs.
   */
  | "missing-dep"
  /** Import failed for another reason: a syntax error, an ESM/CJS mismatch, EISDIR, a read error. */
  | "import"
  /**
   * The module loaded fine and what came back was not usable — no register(),
   * or a register() that returned something without a name/run. A malformed uck,
   * not an unloadable one; it shares the "installed but absent from the registry"
   * problem, so it shares the reporting, and `f <it>` still refuses to call it
   * "unknown".
   */
  | "malformed";

/** A uck directory that is present in the store but did not produce a uck. */
export interface UckLoadFailure {
  /** Registered uck name (the `f <name>` word) — what the operator typed. */
  name: string;
  /** Store bucket, or `npm:<specifier>` for a legacy node_modules source; null when unknown. */
  bucket: string | null;
  /** The uck's directory in the store. */
  dir: string;
  kind: UckFailureKind;
  /** Import specifier that could not be resolved — only for kind "missing-dep". */
  missing: string | null;
  /** Node's / the uck's own first message line. */
  reason: string;
}

/**
 * What a failed import actually meant, pulled out of the error rather than
 * guessed at.
 *
 * `reason` alone is not enough to name a fix: "Cannot find module 'x'" needs
 * `npm install` in the uck dir, and "Cannot use import statement outside a
 * module" needs a `"type": "module"` marker (see ensureModuleMarkers) — the same
 * one-word hint would send an operator hunting for a dependency that is present.
 */
export function classifyLoadError(e: unknown, source: "import" | "register" = "import"): {
  kind: UckFailureKind;
  missing: string | null;
  reason: string;
} {
  const err = e instanceof Error ? e : null;
  const reason = (err ? err.message : String(e)).split("\n")[0];
  // A throwing register() is the uck's own fault whatever it throws. Checked
  // BEFORE the resolution patterns: `require("x")` at the top of register()
  // reaches this with a MODULE_NOT_FOUND message in hand, and would otherwise be
  // reported as an environment problem with an `npm install` hint that cannot
  // fix it (the install runs, the uck still throws, the operator is no wiser).
  if (source === "register") return { kind: "register", missing: null, reason };
  // Node sets `code` on resolution failures; it survives bundling and is the
  // documented discriminator, unlike the wording.
  const code = (err as { code?: unknown } | null)?.code;
  if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") {
    return { kind: "missing-dep", missing: missingSpecifier(err) ?? reason, reason };
  }
  // Belt and braces for a loader that reports the shape without the code, and
  // for a wrapped cause. Substring-only, so a syntax error that happens to
  // mention "module" is not reclassified: this arm requires "cannot find".
  if (/cannot find (?:module|package)/i.test(reason)) {
    return {
      kind: "missing-dep",
      missing: missingSpecifier(err) ?? reason,
      reason,
    };
  }
  // A bundler/dev-server loader rewrites resolution failures. Not hypothetical:
  // `loadUckModule` run under vitest reports
  //   "Failed to load url jsonpath-plus (resolved id: jsonpath-plus) in …/index.js.
  //    Does the file exist?"
  // with NO code and no "cannot find" in it. Classifying that as a generic import
  // failure would point an operator at `f up` for a missing dependency — the same
  // wrong-hint bug, met one layer down. Any loader that says a module URL did not
  // resolve means the thing the issue is about.
  if (/failed to load url|does the file exist\?/i.test(reason)) {
    return {
      kind: "missing-dep",
      missing: missingSpecifier(err) ?? specifierFromLoadUrlFailure(reason),
      reason,
    };
  }
  return { kind: "import", missing: null, reason };
}

/** The specifier out of a "Failed to load url <spec> …" line. */
function specifierFromLoadUrlFailure(reason: string): string | null {
  const m = reason.match(/failed to load url\s+(\S+?)(?:\s|\(|$)/i);
  return m ? m[1] : null;
}

/**
 * The specifier that failed to resolve, or null.
 *
 * Node's resolution message has three real shapes (measured, Node 26, ESM and
 * CJS):
 *   `Cannot find package 'jsonpath-plus' imported from /…/index.js`
 *   `Cannot find module 'definitely-not-here'`
 *   `Cannot find module '/abs/path' imported from /…/index.js`
 * so take the **first** quoted token rather than a whole-pattern match, which
 * would turn case 3 into the whole "… imported from …" clause. `require('x')`
 * is accepted too: that is how a CommonJS uck names the same problem.
 */
function missingSpecifier(err: unknown): string | null {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const quoted = msg.match(/['"]([^'"]+)['"]/);
  if (quoted) return quoted[1];
  const req = msg.match(/require\(['"]([^'"]+)['"]\)/);
  return req ? req[1] : null;
}

/**
 * How to fix one failed uck, as one line with NO trailing parenthetical.
 *
 * The command must end the line. `f` is aimed at terminals and at agents that
 * copy the line into a shell, and a terminal wraps — measured in an 80-column
 * terminal, `… --prefix <dir>   (missing dependency: x)` wrapped the parenthetical
 * onto its own line and an agent that copies the visible line hands the shell
 * four extra argv words. Measured, before this ordering: `npm install --prefix
 * <dir> (missing dependency: fcli-unresolvable-dep)` made npm treat
 * `dependency:` as a package specifier and die with EUNSUPPORTEDPROTOCOL — a
 * "repair" that looked like f being broken. The dependency is named in the
 * command's OWN line above instead, where it costs nothing and cannot be copied
 * by accident.
 */
export function repairHint(f: UckLoadFailure): string {
  switch (f.kind) {
    case "missing-dep":
      // One space, no trailing text: everything after `npm` here is argv.
      return `run: npm install --prefix ${f.dir}`;
    case "register":
      // No install fixes a throwing register(); say so rather than send the
      // operator to npm.
      return "this is the uck's own code, not a missing dependency — update it (f up) or report it upstream";
    case "malformed":
      // No install and no `f up` fixes a uck that returns nothing usable.
      return "the module loaded but registered nothing usable — fix the module code";
    case "import":
      return "the module could not be loaded — reinstall its bucket: run: f up";
  }
}

/**
 * `f <name>` for a uck that is installed but unloadable.
 *
 * Deliberately not the "unknown uck" line: a uck that failed to load is not a
 * uck that was never installed, and merging the two is the bug this replaces.
 *
 * The loader has already printed `f: uck '<name>': <reason>` on its way past the
 * directory, and that line stays — it is what makes an omitted uck visible to
 * `f help` and `f up`, which never reach this path. It is therefore NOT repeated
 * here beyond one summary clause: this block adds what the warning cannot know,
 * namely that the command the operator typed was refused and what to run about
 * it. Both lines exist because they answer different questions ("what is wrong
 * with my store" vs "why did my command not run"), and a caller who captures
 * only the last lines of a chatty install still gets the actionable one.
 */
export function loadFailureMessage(f: UckLoadFailure, attempted: string): string {
  // Every line is `  key: value`, so no value can be mistaken for the next one
  // and the block stays greppable for a machine reading it.
  const what =
    f.kind === "missing-dep"
      ? "is installed but could not load, so"
      : "is installed but failed to load, so";
  // Pad to the longest key ("missing") so the values line up in a column.
  const pad = (k: string) => `  ${k}:${" ".repeat("missing".length - k.length + 1)}`;
  const lines = [
    `f: uck '${f.name}' ${what} 'f ${attempted}' cannot run`,
    `${pad("dir")}${f.dir}`,
    `${pad("cause")}${f.reason}`,
  ];
  if (f.kind === "missing-dep" && f.missing) lines.push(`${pad("missing")}${f.missing}`);
  lines.push(`${pad("fix")}${repairHint(f)}`);
  return lines.join("\n");
}

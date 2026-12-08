/**
 * fcli#6 — a uck whose dependencies are missing must not be reported as a uck
 * that was never installed.
 *
 * The filed symptom, reproduced against origin/main before this file existed:
 *
 *   $ rm -rf ~/.f/ucks/<uck>/node_modules
 *   $ f <that uck> <cmd>
 *   f: unknown uck '<uck>'            # no mention of the missing module
 *   $ f --version
 *   f: uck <uck>: Cannot find module '<dep>'   # the only signal, wrong command
 *
 * Three agents on the fleet concluded the store had been wiped. It had not; one
 * `npm install` was missing. The class rule this pins: **an installed uck that
 * cannot load is a different state from an absent uck, and the answer must name
 * the uck, the missing dependency, and the command that fixes it.**
 *
 * The assertions are on the collected UckLoadFailure STRUCTURE rather than on
 * prose, because CONTRACT.md N20 makes structural classification the rule: a
 * test that greps a message would keep passing if the message got reworded into
 * something equally useless. The user-visible string is asserted once, for the
 * two things it must contain, and separately asserted NOT to be "unknown uck".
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { loadUckModule } from "../src/registry.js";
import {
  classifyLoadError,
  loadFailureMessage,
  repairHint,
  type UckLoadFailure,
} from "../src/load_failure.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIX = join(HERE, "fixtures");
const CLI = join(HERE, "..", "dist", "index.js");

afterEach(() => vi.restoreAllMocks());

/** Load a fixture uck, returning what core loaded and what core refused. */
async function load(name: string, dir = join(FIX, name)) {
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const failures: UckLoadFailure[] = [];
  const ucks = await loadUckModule(
    join(dir, "index.js"),
    name,
    "1.0.0",
    `store:${name}`,
    failures,
  );
  err.mockRestore();
  return { ucks, failures };
}

describe("classifyLoadError: what a failed import actually meant", () => {
  // Node's own message shapes, all four of which have been observed in the wild.
  // The specifier is what an operator acts on, so each case asserts it.
  const cases: [string, unknown, string][] = [
    [
      "ESM bare specifier",
      Object.assign(
        new Error(
          "Cannot find package 'jsonpath-plus' imported from /home/u/.f/ucks/b/fj/index.js",
        ),
        { code: "ERR_MODULE_NOT_FOUND" },
      ),
      "jsonpath-plus",
    ],
    [
      "CJS require",
      Object.assign(
        new Error("Cannot find module 'jsonpath-plus'\nRequire stack:\n- /x/index.js"),
        { code: "MODULE_NOT_FOUND" },
      ),
      "jsonpath-plus",
    ],
    [
      "absolute path form",
      Object.assign(
        new Error(
          "Cannot find module '/home/u/.f/ucks/b/fj/lib/helper.js' imported from /home/u/.f/ucks/b/fj/index.js",
        ),
        { code: "ERR_MODULE_NOT_FOUND" },
      ),
      "/home/u/.f/ucks/b/fj/lib/helper.js",
    ],
    [
      "require() call form",
      new Error("Cannot find module 'definitely-not-here' (require('definitely-not-here'))"),
      "definitely-not-here",
    ],
  ];

  for (const [label, error, missing] of cases) {
    it(`names the dependency: ${label}`, () => {
      const r = classifyLoadError(error);
      expect(r.kind).toBe("missing-dep");
      expect(r.missing).toBe(missing);
    });
  }

  it("does not call a syntax error a missing dependency", () => {
    // The false positive to avoid: if this classified as missing-dep, the hint
    // would tell the operator to `npm install` a package that is present, and
    // the real cause (an ESM/CJS mismatch) would stay unfixed.
    const r = classifyLoadError(
      new SyntaxError("Cannot use import statement outside a module"),
    );
    expect(r.kind).toBe("import");
    expect(r.missing).toBeNull();
  });

  it("a throwing register() is the uck's fault even when it throws MODULE_NOT_FOUND", () => {
    // The other half of "do not merge the cases". `require("x")` at the top of
    // register() produces a message identical to a real missing dependency; if
    // source were inferred from the text, this uck would get an `npm install`
    // hint, the install would succeed, and the uck would still be missing.
    const r = classifyLoadError(
      Object.assign(new Error("Cannot find module 'jsonpath-plus'"), {
        code: "MODULE_NOT_FOUND",
      }),
      "register",
    );
    expect(r.kind).toBe("register");
    expect(r.missing).toBeNull();
  });
});

describe("loadUckModule reports the uck it refuses to load", () => {
  it("a missing dependency is collected, with a runnable repair", async () => {
    // The fixture is WRITTEN into an isolated dir rather than committed under
    // test/fixtures/, because a committed fixture is loaded from inside the repo
    // and the repo's own node_modules is its ancestor: put the fake package
    // there and this test would assert a load failure that cannot happen.
    const { root, base } = isolatedRoot("fcli6-unit");
    const dir = join(base, "missingdep");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "index.js"),
      `import { JSONPath } from "${MISSING_DEP}";\nexport function register() { return { name: "missingdep", desc: "d", run: () => JSONPath({ path: "$.a", json: { a: 1 } }) }; }\nexport default { register };\n`,
    );
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "missingdep", type: "module", dependencies: { [MISSING_DEP]: "^1.0.0" } }) + "\n",
    );
    try {
      const { ucks, failures } = await load("missingdep", dir);
      // Nothing loads — that part of the old behaviour was correct.
      expect(ucks).toEqual([]);
      expect(failures).toHaveLength(1);
      const f = failures[0];
      expect(f.name).toBe("missingdep");
      expect(f.bucket).toBe("store:missingdep");
      expect(f.dir).toBe(dir);
      expect(f.kind).toBe("missing-dep");
      expect(f.missing).toBe(MISSING_DEP);
      // The hint is ONLY the command, and the command ends with the directory:
      // the specifier must NOT be glued after it, or a terminal wraps it and an
      // agent copies `fcli-unresolvable-dep)` into the shell as argv.
      expect(repairHint(f)).toBe(`run: npm install --prefix ${dir}`);
      // The whole block still names the specifier, on its own line.
      expect(loadFailureMessage(f, "missingdep")).toContain(MISSING_DEP);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a throwing register() is reported as register, and gets no install hint", async () => {
    const { ucks, failures } = await load("throwing");
    expect(ucks).toEqual([]);
    expect(failures).toHaveLength(1);
    expect(failures[0].kind).toBe("register");
    expect(failures[0].missing).toBeNull();
    expect(failures[0].reason).toContain("boom in register");
    expect(repairHint(failures[0])).not.toContain("npm");
  });

  it("omitting the failures argument keeps the old signature working", async () => {
    // In-process callers (tests, any future embedder) pass 4 args. They must
    // still get the warning on stderr and an empty result, not a TypeError.
    const { root, base } = isolatedRoot("fcli6-sig");
    const dir = join(base, "missingdep");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "index.js"),
      `import { JSONPath } from "${MISSING_DEP}";\nexport function register() { return { name: "missingdep", desc: "d", run: () => {} }; }\nexport default { register };\n`,
    );
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const ucks = await loadUckModule(
        join(dir, "index.js"),
        "missingdep",
        "1.0.0",
        "store:missingdep",
      );
      expect(ucks).toEqual([]);
      expect(err).toHaveBeenCalledWith(expect.stringContaining(MISSING_DEP));
    } finally {
      err.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the two states stay two different messages", () => {
  const failure: UckLoadFailure = {
    name: "fj",
    bucket: "kensand-fcli-ucks",
    dir: "/home/u/.f/ucks/kensand-fcli-ucks/fj",
    kind: "missing-dep",
    missing: "jsonpath-plus",
    reason: "Cannot find package 'jsonpath-plus'",
  };

  it("names the uck, the dependency, and how to fix it", () => {
    const msg = loadFailureMessage(failure, "fj");
    expect(msg).toContain("'fj'");
    expect(msg).toContain("jsonpath-plus");
    expect(msg).toContain("npm install");
    expect(msg).toContain("/home/u/.f/ucks/kensand-fcli-ucks/fj");
  });

  // The regression this whole change exists for.
  it("never says 'unknown uck'", () => {
    expect(loadFailureMessage(failure, "fj")).not.toMatch(/unknown uck/);
  });

  it("an unloadable uck's message is not the absent-uck message", () => {
    // The other side of the definition of done. The absent-uck line lives in
    // cli.ts and is asserted end-to-end below (it is only reachable through a
    // real store); here the property is that the two strings differ in both
    // directions, so neither case can be served by the other's message.
    const msg = loadFailureMessage(failure, "fj");
    const absent = `f: unknown uck 'fj'. Run 'f' to list ucks, 'f search <query>' to look one up.`;
    expect(msg).not.toBe(absent);
    expect(absent).not.toMatch(/is installed but|npm install/);
  });
});

describe("a refused uck is a failed run, whatever the reason", () => {
  // Asserted through the message/hint pair, and the exit code through the CLI
  // below. A per-kind exit predicate is what got this wrong once: written to be
  // precise, it assigned 0 in two of four cases and so overwrote the exit code
  // core's run() catch had already set (stdout-drain C5 measures that).
  const failure = (kind: UckLoadFailure["kind"]): UckLoadFailure => ({
    name: "fj",
    bucket: "b",
    dir: "/s/b/fj",
    kind,
    missing: kind === "missing-dep" ? "jsonpath-plus" : null,
    reason: "boom",
  });

  it("every kind names the uck and refuses the command", () => {
    for (const kind of ["missing-dep", "register", "import", "malformed"] as const) {
      const msg = loadFailureMessage(failure(kind), "fj");
      expect(msg).toContain("'fj'");
      expect(msg).toContain("cannot run");
      expect(msg).not.toMatch(/unknown uck/);
    }
  });

  it("only the missing-dependency kind is sold as installable", () => {
    // The distinction that keeps the cases from collapsing into one useless
    // message: an operator who runs `npm install` against a uck whose
    // register() throws fixes nothing, and then believes the store is healthy
    // because the install succeeded.
    expect(repairHint(failure("missing-dep"))).toContain("npm install");
    for (const kind of ["register", "import", "malformed"] as const)
      expect(repairHint(failure(kind))).not.toMatch(/\bnpm install\b/);
  });
});

/**
 * End-to-end, against the built CLI in a throwaway HOME — the same shape as
 * test/local-source.test.js, and necessary for the same reason: registry.ts
 * freezes the store path at import time, so an in-process HOME swap would
 * operate on the operator's real ~/.f/ucks.
 */
function runF(home: string, cwd: string, args: string[]) {
  const child = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    // A source that cannot be fetched, so only the local fixture is installed.
    //
    // The fixture's declared dependency must be UNREACHABLE, not merely
    // uncached: installUckDeps runs `npm i` in the uck dir and inherits this
    // env, so a warm cache plus an isolated HOME would let it SUCCEED and the
    // store would be healthy — testing nothing. A registry that answers nothing
    // produces the real ERR_MODULE_NOT_FOUND the issue is about.
    //
    // Nothing from process.env is passed through, on purpose — see fEnv.
    env: fEnv(home),
  });
  return {
    // stdio:"pipe" does NOT merge the streams; all of these assertions live on
    // stderr, so returning stdout alone would silently drop them.
    all: `${child.stdout ?? ""}${child.stderr ?? ""}`,
    out: child.stdout ?? "",
    err: child.stderr ?? "",
    code: child.status,
  };
}

/**
 * The dependency this suite needs to be genuinely unresolvable.
 *
 * `fcli-unresolvable-dep` is not a real package. That is deliberate and is the
 * only way to make this suite mean the same thing on every machine. The obvious
 * choice — jsonpath-plus, the module from the issue — SILENTLY WORKS on any
 * machine where an ancestor of the temp dir has a node_modules containing it:
 * measured on the author's box, `/tmp/node_modules/jsonpath-plus` (left there by
 * an unrelated `npm install --prefix /tmp/…`) made every "missing dependency"
 * fixture load successfully and six of these tests failed with no bug anywhere.
 * A fake name cannot be present in an ancestor; it can only be absent.
 */
const MISSING_DEP = "fcli-unresolvable-dep";

/**
 * A directory with no node_modules in ANY ancestor.
 *
 * Node resolves a uck's imports by walking up from the *uck file*, so a fixture
 * under /tmp/xyz inherits /tmp/node_modules — and a fixture under /tmp is the
 * same trap one level up. mkdtempSync takes the template literally, so a
 * multi-level template lands the fixture two deep and nothing above it can be a
 * project. This is the same hazard store.ts names for the *store* path ("the f
 * store would resolve inside the current directory") arriving from the import
 * side. `roots` cleanup therefore deletes the outer directory, not the inner one.
 */
function isolatedRoot(prefix: string): { root: string; base: string } {
  const outer = mkdtempSync(join(tmpdir(), prefix + "-"));
  return { root: outer, base: join(outer, "w") };
}

/**
 * The npm environment for the REPAIR leg: runF's blocked registry, lifted.
 *
 * The empty-string overrides are load-bearing and were found by being wrong.
 * An empty `npm_config_offline` is not the same as an unset one — npm keeps the
 * key with an empty *string* value (visible in `npm config ls --json` as
 * `"offline" = ""` rather than a boolean) and resolution then dies with
 * EUNSUPPORTEDPROTOCOL. Measured: the leg silently skipped on every machine.
 * Empty STRING overrides work, so they stay; do not "clean them up".
 */
const runNpmEnv = {
  npm_config_registry: "https://registry.npmjs.org",
  npm_config_offline: "",
  npm_config_audit: "false",
  npm_config_fund: "false",
};

/**
 * The environment runF uses, exported as a builder so the repair leg can start
 * from the SAME object rather than a hand-copied one. Copying it by hand is how
 * the leg inherited an unrelated failure: vitest is itself launched by npm, so
 * `npm_config_*` vars describing the *fcli install* (a `dependency:` specifier,
 * in this case) leak into any child and kill it with EUNSUPPORTEDPROTOCOL before
 * it reaches the registry at all. Setting a key is not enough — the inherited
 * ones must go.
 */
function fEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {
    HOME: home,
    PATH: process.env.PATH,
    F_UCKS_REPO: "https://invalid.invalid/none.git",
    npm_config_registry: "http://127.0.0.1:9/",
    npm_config_offline: "true",
    npm_config_audit: "false",
    npm_config_fund: "false",
    ...extra,
  };
  return base;
}

/**
 * A store holding one healthy uck and one whose declared dependency is absent.
 *
 * The healthy uck is not decoration: without it, "the broken uck's failure did
 * not break the good command" is untestable, and that property is what stops
 * this fix turning one bad uck into a machine-wide outage.
 */
let roots: string[] = [];

function brokenStore(): {
  root: string;
  home: string;
  cwd: string;
  src: string;
  uckDir: string;
} {
  const { root, base } = isolatedRoot("fcli6");
  roots.push(root);
  const home = join(base, "home");
  const src = join(base, "src");
  const cwd = join(base, "cwd");
  const uckDir = join(src, "needsdep");
  mkdirSync(join(home, ".f"), { recursive: true });
  mkdirSync(join(src, "healthy"), { recursive: true });
  mkdirSync(uckDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });

  writeFileSync(
    join(src, "healthy/index.js"),
    `export function register() { return { name: "healthy", desc: "a working uck", run: () => console.log("healthy ok") }; }\nexport default { register };\n`,
  );
  writeFileSync(join(src, "healthy/package.json"), '{ "type": "module" }\n');

  writeFileSync(
    join(uckDir, "index.js"),
    `import { JSONPath } from "${MISSING_DEP}";\nexport function register() { return { name: "needsdep", desc: "a uck with a missing dep", run: () => console.log(JSONPath({ path: "$.a", json: { a: 1 } })) }; }\nexport default { register };\n`,
  );
  writeFileSync(
    join(uckDir, "package.json"),
    JSON.stringify({
      name: "needsdep",
      type: "module",
      dependencies: { [MISSING_DEP]: "^1.0.0" },
    }) + "\n",
  );

  // Global config, so no f.config.json in cwd can shadow the store path.
  writeFileSync(
    join(home, ".f/f.config.json"),
    JSON.stringify({ ucks: [src] }, null, 2) + "\n",
  );
  return { root, home, cwd, src, uckDir };
}

/**
 * The same store, but the broken uck declares a dependency that COULD be
 * installed — which is what `npm install --prefix <dir>` must actually be able to
 * do for the hint to be honest about fixing the problem.
 *
 * The two fixtures are separate because these two requirements are in direct
 * conflict, and that conflict is the reason this suite was environment-fragile
 * at first. Proving a load failure needs a specifier that cannot be present in
 * ANY ancestor node_modules (so no real package name, above); proving the repair
 * leg needs one that CAN be installed from the registry (so a real name). One
 * fixture cannot do both: the unresolvable name makes the repair leg a 404 on
 * every machine, and a real name makes the load failure depend on whether some
 * unlucky ancestor of the temp dir happens to contain it.
 */
function repairableStore(dep: string) {
  const s = brokenStore();
  // Both files rewritten: the fixture's import names the FAKE specifier (so the
  // first failure is deterministic), while its manifest declares a REAL one (so
  // `npm install` has something to fetch). They disagree, and that is fine —
  // Node reports the import, and the install fixes the manifest. The uck is then
  // re-written below to import the real one, so the post-repair run must load.
  writeFileSync(
    join(s.uckDir, "package.json"),
    JSON.stringify({ name: "needsdep", type: "module", dependencies: { [dep]: "*" } }) + "\n",
  );
  writeFileSync(
    join(s.uckDir, "index.js"),
    // Imports a specifier npm can resolve, but declared nowhere: this is what
    // makes the load fail while leaving `npm install --prefix <dir>` able to fix
    // it. Importing MISSING_DEP here would leave the uck broken after a
    // successful install, and the test would measure the wrong thing.
    `import { existsSync } from "node:fs";\nimport { JSONPath } from "${dep}";\nexport function register() { return { name: "needsdep", desc: "a uck with a missing dep", run: () => console.log(existsSync("."), JSONPath({ path: "$.a", json: { a: 1 } })) }; }\nexport default { register };\n`,
  );
  return s;
}

describe("fcli#6 end to end", () => {
  afterEach(() => {
    for (const r of roots) rmSync(r, { recursive: true, force: true });
    roots = [];
  });

  it("the typed command names the uck, the dependency and the fix — and exits 1", () => {
    const s = brokenStore();
    // First run installs the store (deps cannot be fetched: no node_modules).
    runF(s.home, s.cwd, []);
    const r = runF(s.home, s.cwd, ["needsdep"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("'needsdep'");
    expect(r.err).toContain(MISSING_DEP);
    expect(r.err).toContain("npm install");
    // The store bucket's path is what makes the hint runnable, not decorative.
    expect(r.err).toContain(join(s.home, ".f", "ucks"));
    expect(r.err).not.toMatch(/unknown uck 'needsdep'/);
  });

  it("a healthy uck still answers, and still exits 0", () => {
    const s = brokenStore();
    runF(s.home, s.cwd, []);
    const r = runF(s.home, s.cwd, ["healthy"]);
    expect(r.out).toContain("healthy ok");
    expect(r.code).toBe(0);
    // The peer's problem is reported, not hidden — just not as this command's failure.
    expect(r.err).toContain(MISSING_DEP);
  });

  it("an absent uck is still 'unknown uck', even with a broken store present", () => {
    const s = brokenStore();
    runF(s.home, s.cwd, []);
    const r = runF(s.home, s.cwd, ["neverinstalled"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("unknown uck 'neverinstalled'");
    // And NOT the load-failure wording: the two answers must stay separable.
    expect(r.err).not.toMatch(/neverinstalled.*is installed but/);
  });

  it("the printed hint is a command that actually repairs the store", () => {
    // A hint nobody can run is decoration, and a hint pointed at the wrong
    // directory is worse than none: it "succeeds" and the uck stays broken. So
    // this extracts the command f printed, runs it VERBATIM, and requires the
    // uck to load afterwards.
    //
    // Uses a real (tiny) dependency, for the reason documented on
    // repairableStore(): the suite's unresolvable fake specifier cannot be
    // installed, so running the hint against it would prove only that npm can
    // return a 404.
    const dep = "is-extended";
    const s = repairableStore(dep);
    runF(s.home, s.cwd, []);
    const broken = runF(s.home, s.cwd, ["needsdep"]);
    expect(broken.code).toBe(1);
    const line = broken.err
      .split("\n")
      .find((l) => l.includes("npm install --prefix"));
    expect(line).toBeTruthy();
    // The uck's OWN store directory — not the bucket, not the store root, not
    // home. `--prefix` at any of those installs somewhere the uck cannot see.
    const uckDirStore = join(s.home, ".f", "ucks", "src", "needsdep");
    expect(line).toContain(uckDirStore);

    // Split on whitespace and then assert there is NOTHING after the directory:
    // a hint with trailing prose gets those words to the shell as argv.
    const argv = line!.slice(line!.indexOf("npm install")).trim().split(/\s+/);
    expect(argv[3]).toBe(uckDirStore);
    expect(argv.length).toBe(4);
    const fixed = spawnSync(argv[0], argv.slice(1), {
      encoding: "utf8",
      // Same base as runF with the block lifted; nothing else inherited,
      // because vitest is launched BY npm and its npm_config_* would otherwise
      // reach here (measured: an inherited `dependency:` specifier killed this
      // leg with EUNSUPPORTEDPROTOCOL before it touched the registry).
      env: fEnv(s.home, runNpmEnv),
    });
    expect(fixed.status, `npm said: ${fixed.stderr}`).toBe(0);
    expect(
      existsSync(join(s.home, ".f", "ucks", "src", "needsdep", "node_modules")),
      "npm installed somewhere other than the directory the hint named",
    ).toBe(true);
    const after = runF(s.home, s.cwd, ["needsdep"]);
    expect(after.err, after.err).not.toMatch(/is installed but could not load/);
  });

  it("a partial uck list says it is partial", () => {
    const s = brokenStore();
    runF(s.home, s.cwd, []);
    const r = runF(s.home, s.cwd, []);
    expect(r.out).toContain("healthy");
    expect(r.out).not.toMatch(/^needsdep$/m);
    // "the list came back empty" was read as "the store was wiped". Say which it is.
    expect(r.err).toMatch(/failed to load/);
    expect(r.err).toContain("needsdep");
  });
});

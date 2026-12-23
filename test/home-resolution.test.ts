// Where the f store lives, and what happens to a HOME that cannot name an
// absolute directory.
//
// Why this test exists: fHome() used to be `join(process.env.HOME ?? "", ".f")`.
// The tool shell hands a process HOME set-but-EMPTY, and join("", ".f") is the
// RELATIVE path ".f" -- so `f` seeded its config and uck store INSIDE the current
// working directory and left a junk `.f/` in whatever repo the caller was standing
// in. Worse, the project-config walk re-loads a config found by walking up to `/`,
// so a stray `.f` at `/` shadows the real store on every later run and looks
// exactly like "the store lost all its ucks".
//
// Each case asserts the same pair: the exit status fcli must give, and -- the
// part that actually regressed -- that NOTHING was created under the cwd.
//
// ONE CASE HERE WAS REPLACED, and the replacement is on the record rather than
// quietly dropped: the empty-HOME case used to assert a refusal mentioning an
// "absolute home", on the theory that falling through to os.homedir() would be
// luck rather than a contract. fcli#13 measured that the account passwd entry
// answers even when HOME="" (os.homedir() returns "" but the entry for the numeric
// uid still names a home), so that refusal threw an available answer away AND made
// `HOME= f ...` disagree with `env -u HOME f ...` about the same machine. Both now
// resolve to the same thing -- a NAMED no-store state -- which is what
// test/store-home-in-use.test.ts pins. The invariant that actually mattered here
// (never write the store into the cwd) is kept in that file too.
//
// Tests spawn the built CLI with an explicit HOME/F_HOME because the store path is
// resolved at module scope; an in-process test cannot point it at a scratch store.
// HOME is always stated on purpose. It must never be merely "absent from the
// child env": the runner's own HOME is inherited by spawn when a key is omitted,
// and the real HOME contains a store, so an omitted HOME silently tests the
// developer's machine instead of the contract. The unset-HOME case is covered in
// test/store-home-in-use.test.ts, where it can be removed for real with
// `env --unset=HOME`.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO, "dist", "index.js");

/** Run the shipped CLI from inside `cwd` with EXACTLY the given env plus PATH. */
function runBare(cwd: string, env: Record<string, string> = {}, args: string[] = []) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
    timeout: 20000,
  });
  return { code: res.status, out: (res.stdout ?? "") + (res.stderr ?? "") };
}

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "f-home-test-"));
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  return { root, cwd };
}

describe("store home resolution (#1704)", () => {
  it("refuses a relative HOME instead of writing the store into the cwd", () => {
    const { root, cwd } = scratch();
    try {
      const r = runBare(cwd, { HOME: "relhome", F_HOME: "", F_HOME_OPT_IN: "" });
      expect(r.code, `expected non-zero, got ${r.code}: ${r.out}`).not.toBe(0);
      expect(r.out).toMatch(/home/i);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.out}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses an EMPTY HOME for a command that needs a store, without touching the cwd (fcli#13: a named no-store state)", () => {
    // The words changed, the invariant did not. See the header: this case asserted
    // /absolute home/i and now asserts the no-store refusal, because the answer the
    // old refusal threw away is reached through F_HOME_OPT_IN rather than silently.
    // The load-bearing assertion is the last one: no `.f` under the cwd, ever.
    const { root, cwd } = scratch();
    try {
      // `v` is a uck, so it needs the store; bare help would answer 0 with an empty
      // list and prove nothing about refusal.
      const r = runBare(cwd, { HOME: "", F_HOME_OPT_IN: "" }, ["v"]);
      expect(r.code, `expected non-zero, got ${r.code}: ${r.out}`).not.toBe(0);
      expect(r.out).toMatch(/no store home/i);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.out}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a relative F_HOME: an override is not exempt from the rule", () => {
    const { root, cwd } = scratch();
    try {
      const r = runBare(cwd, { HOME: cwd, F_HOME: "relstore", F_HOME_OPT_IN: "" });
      expect(r.code, `expected non-zero, got ${r.code}: ${r.out}`).not.toBe(0);
      expect(r.out).toMatch(/F_HOME/);
      expect(existsSync(join(cwd, ".f"))).toBe(false);
      expect(existsSync(join(cwd, "relstore"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("uses an absolute F_HOME override verbatim, and never the cwd", () => {
    const { root, cwd } = scratch();
    const store = join(root, "elsewhere");
    mkdirSync(store, { recursive: true });
    try {
      const r = runBare(cwd, { HOME: cwd, F_HOME: store, F_HOME_OPT_IN: "" });
      expect(r.code, `expected success, got ${r.code}: ${r.out}`).toBe(0);
      expect(existsSync(join(store, ".f", "f.config.json"))).toBe(true);
      expect(existsSync(join(cwd, ".f"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("accepts an absolute HOME and writes the store there only", () => {
    const { root, cwd } = scratch();
    const home = join(root, "home");
    mkdirSync(home, { recursive: true });
    try {
      const r = runBare(cwd, { HOME: home, F_HOME: "", F_HOME_OPT_IN: "" });
      expect(r.code, `expected success, got ${r.code}: ${r.out}`).toBe(0);
      expect(existsSync(join(home, ".f", "f.config.json"))).toBe(true);
      expect(existsSync(join(cwd, ".f"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // A store-less run reaches `f help`. Bare `f` was dropped rather than renamed:
  // with no store it prints an empty name list, so `existsSync(join(cwd, ".f"))`
  // cannot tell "refused" from "seeded nothing", and asserting the exit status
  // would pin behaviour no user depends on. The cwd invariant and the refusal are
  // both asserted with a command that DOES need the store, in each file:
  // `f v` here and in store-home-in-use.test.ts, which also asserts the account
  // store is left untouched.
  it("answers a bare help request with no store, and says there is none", () => {
    const { root, cwd } = scratch();
    try {
      const res = spawnSync(
        "env",
        ["--unset=HOME", "--unset=F_HOME", "--unset=F_HOME_OPT_IN",
         `PATH=${process.env.PATH}`, process.execPath, CLI, "help"],
        { cwd, encoding: "utf8", timeout: 20000 },
      );
      const out = (res.stdout ?? "") + (res.stderr ?? "");
      expect(res.status, `expected a help answer, got ${res.status}: ${out}`).toBe(0);
      expect(out).toMatch(/^f v\d+/);
      expect(out).toMatch(/no store home/i);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${out}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a command that needs a store when HOME names nothing", () => {
    // The bare-help case above cannot distinguish refusal from a silent empty
    // store, so the same env is checked with a command that must have one.
    const { root, cwd } = scratch();
    try {
      const res = spawnSync(
        "env",
        ["--unset=HOME", "--unset=F_HOME", "--unset=F_HOME_OPT_IN",
         `PATH=${process.env.PATH}`, process.execPath, CLI, "v"],
        { cwd, encoding: "utf8", timeout: 20000 },
      );
      const out = (res.stdout ?? "") + (res.stderr ?? "");
      expect(res.status, `expected refusal, got ${res.status}: ${out}`).not.toBe(0);
      expect(out).toMatch(/no store home/i);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${out}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

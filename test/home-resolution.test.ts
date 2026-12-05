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
// Tests spawn the built CLI with an explicit HOME/F_HOME because the store path is
// resolved at module scope; an in-process test cannot point it at a scratch store.
// HOME is always stated on purpose. It must never be merely "absent from the
// child env": the runner's own HOME is inherited by spawn when a key is omitted,
// and the real HOME contains a store, so an omitted HOME silently tests the
// developer's machine instead of the contract. The genuinely-UNSET-HOME case lives
// in test/store-home-in-use.test.ts, where the key is removed with
// `env --unset=NAME` rather than omitted.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO, "dist", "index.js");

/** Run the shipped CLI from inside `cwd` with EXACTLY the given env plus PATH. */
function runBare(cwd: string, env: Record<string, string> = {}) {
  const res = spawnSync(process.execPath, [CLI], {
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
      const r = runBare(cwd, { HOME: "relhome" });
      expect(r.code, `expected non-zero, got ${r.code}: ${r.out}`).not.toBe(0);
      expect(r.out).toMatch(/home/i);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.out}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("never puts the store in the cwd for an EMPTY HOME", () => {
    // The invariant that actually matters, and the one 79ab337 was written to
    // hold. 79ab337 additionally refused an empty HOME outright; that refusal is
    // superseded by test/store-home-in-use.test.ts, which measured that the
    // passwd entry for the numeric uid still names an absolute home when
    // HOME="" (os.homedir() returns "" there, os.userInfo().username does not),
    // so the caller gets the account store instead of an exit 1. Refusing was
    // one way to protect this invariant; resolving is another, and this
    // assertion is the part that must survive either way.
    const { root, cwd } = scratch();
    try {
      const r = runBare(cwd, { HOME: "" });
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.out}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a relative F_HOME: an override is not exempt from the rule", () => {
    const { root, cwd } = scratch();
    try {
      const r = runBare(cwd, { HOME: cwd, F_HOME: "relstore" });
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
      const r = runBare(cwd, { HOME: cwd, F_HOME: store });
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
      const r = runBare(cwd, { HOME: home });
      expect(r.code, `expected success, got ${r.code}: ${r.out}`).toBe(0);
      expect(existsSync(join(home, ".f", "f.config.json"))).toBe(true);
      expect(existsSync(join(cwd, ".f"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

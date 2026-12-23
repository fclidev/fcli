// fcli#13 — the store home must be a state the caller can SEE, not a guess it has
// to survive.
//
// Two holes, both measured on the shipped bundle before this branch:
//
// (i) `env -u HOME f ...` was used as a "there is no store here" probe and was not
//     one. With HOME removed `os.homedir()` still resolves the passwd entry, so the
//     run silently used the real account store: exit 0, no `.f` in cwd, and every
//     refusal path in fHome() unreachable through the one invocation used to test
//     for a refusal. Here, HOME naming nothing is a NO-STORE run that says so, and
//     the account store is reachable only through an explicit opt-in
//     (F_HOME_OPT_IN=1) that reports itself as `[HOME+opt-in]`.
//
// (ii) An absolute HOME with no store was seeded in silence: `HOME=/tmp/scratch
//     f --version` exited 0 with 0 bytes of stderr and left a near-empty store
//     behind while a populated store sat elsewhere. Two workers, two valid stores,
//     neither told — "0 ucks" read as "nothing installed". HOME stays authoritative
//     (this is a notice, not a re-point), but a seed that CREATES a store while an
//     account store exists elsewhere is announced, with the F_HOME= to set instead.
//
// Method note, because it is how an earlier run got a bogus RED: every case spawns
// `env` with explicit assignments and `--unset=`, and asserts against the BUILT
// bundle. Omitting a key from a spawn env inherits the RUNNER's value, so an
// "unset HOME" test that omits HOME tests the developer's machine instead of the
// contract. Run the suite through `npm test`, which builds first.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO, "dist", "index.js");
const ACCOUNT_HOME = homedir();
const ACCOUNT_STORE = join(ACCOUNT_HOME, ".f", "f.config.json");

/** True when this box has a populated account store (the C2 precondition). */
const accountStoreExists = existsSync(ACCOUNT_STORE);

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "f-store-home-"));
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  return { root, cwd };
}

/**
 * Run the built CLI as `env <vars> <node> <cli> [args]`: `NAME=v` assigns, a bare
 * `NAME` REMOVES (`--unset=NAME`). Both are spelled out so no case depends on what
 * the runner happens to have in its own environment — including F_HOME and
 * F_HOME_OPT_IN, which are removed by default in every case.
 */
function runEnv(cwd: string, env: string[], args: string[] = []) {
  const vars: string[] = [];
  for (const e of env) vars.push(e.includes("=") ? e : `--unset=${e}`);
  const res = spawnSync(
    "env",
    [...vars, `PATH=${process.env.PATH}`, process.execPath, CLI, ...args],
    { cwd, encoding: "utf8", timeout: 30000 },
  );
  return {
    code: res.status,
    out: res.stdout ?? "",
    err: res.stderr ?? "",
    all: (res.stdout ?? "") + (res.stderr ?? ""),
  };
}

const firstLine = (s: string) => s.split("\n")[0].trim();
const NO_STORE = /no store home/i;
const NOTICE = /seeding a fresh store/i;

describe("hole (i): HOME naming nothing is a no-store run, not a silent account store", () => {
  it("an UNSET HOME does not resolve the account store: the run says there is no store", () => {
    // The canonical probe. Measured on main from a scratch cwd: exit 0, no `.f` in
    // cwd — i.e. it ran fine against the account store and said nothing. The fix is
    // not "resolve it and hide it" and not "resolve it and stay mute": the run
    // refuses and names the three ways to get a store.
    //
    // `f --version` is asserted as the OTHER half, in the last case of this block:
    // it answers from package.json, so it stays 0. Refusing it would be theatre, and
    // so would asserting only commands that happen to need the store.
    const { root, cwd } = scratch();
    try {
      for (const args of [["v"], ["store", "home"], ["up"]]) {
        const r = runEnv(cwd, ["HOME", "USER", "LOGNAME", "F_HOME", "F_HOME_OPT_IN"], args);
        expect(r.code, `${JSON.stringify(args)}: expected refusal, got ${r.code}: ${r.all}`).not.toBe(0);
        expect(r.err, `${JSON.stringify(args)}`).toMatch(NO_STORE);
        expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.all}`).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("an EMPTY HOME is the same state as an unset one, not a different answer", () => {
    // Measured on main: `HOME= f v` exited 1 with "cannot resolve an absolute home
    // directory" while `env -u HOME f v` exited 0 — the same machine described two
    // ways. `HOME=` and `env -u HOME` must now agree, and both must name the same
    // fix. (os.homedir() returns "" for HOME="" on Linux and the passwd home for an
    // unset HOME, which is exactly the inconsistency this pins down.)
    const { root, cwd } = scratch();
    try {
      const empty = runEnv(cwd, ["HOME=", "F_HOME", "F_HOME_OPT_IN"], ["v"]);
      const unset = runEnv(cwd, ["HOME", "F_HOME", "F_HOME_OPT_IN"], ["v"]);
      expect(empty.code, `HOME= output: ${empty.all}`).not.toBe(0);
      expect(unset.code, `unset HOME output: ${unset.all}`).not.toBe(0);
      expect(empty.err).toMatch(NO_STORE);
      expect(unset.err).toMatch(NO_STORE);
      expect(existsSync(join(cwd, ".f"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("`f store home` names the store and WHO NAMED it, so the probe has an honest form", () => {
    // The question `env -u HOME` was used to ask is answerable directly now, and
    // it is core (src/storehome.ts) so it answers against an empty or broken store.
    const { root, cwd } = scratch();
    const store = join(root, "elsewhere");
    mkdirSync(store, { recursive: true });
    try {
      const byEnv = runEnv(cwd, [`HOME=${cwd}`, "F_HOME"], ["store", "home"]);
      expect(byEnv.code, `expected success: ${byEnv.all}`).toBe(0);
      expect(firstLine(byEnv.out)).toContain(join(cwd, ".f"));
      expect(firstLine(byEnv.out)).toMatch(/\[HOME\]/);

      const byOverride = runEnv(cwd, [`HOME=${cwd}`, `F_HOME=${store}`], ["store", "home"]);
      expect(byOverride.code, `expected success: ${byOverride.all}`).toBe(0);
      expect(firstLine(byOverride.out)).toContain(join(store, ".f"));
      expect(firstLine(byOverride.out)).toMatch(/\[F_HOME\]/);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${byOverride.all}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("F_HOME set-but-empty is no override: an empty override must not re-scope the store", () => {
    const { root, cwd } = scratch();
    try {
      const r = runEnv(cwd, [`HOME=${cwd}`, "F_HOME="], ["store", "home"]);
      expect(r.code, `expected success: ${r.all}`).toBe(0);
      expect(firstLine(r.out)).toContain(join(cwd, ".f"));
      expect(firstLine(r.out)).toMatch(/\[HOME\]/);
      expect(existsSync(join(cwd, ".f"))).toBe(false); // nothing seeded by a probe
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the account store is reachable by EXPLICIT opt-in, and the opt-in reports itself", () => {
    // Nothing is re-pointed and nothing is guessed: F_HOME_OPT_IN=1 is the caller
    // asking for the account home, and `store home` attributes it as HOME+opt-in
    // rather than pretending HOME said so.
    const { root, cwd } = scratch();
    try {
      const r = runEnv(
        cwd,
        ["--unset=HOME", "F_HOME_OPT_IN=1", "F_HOME"],
        ["store", "home"],
      );
      expect(r.code, `expected success: ${r.all}`).toBe(0);
      expect(firstLine(r.out)).toContain(join(ACCOUNT_HOME, ".f"));
      expect(firstLine(r.out)).toMatch(/\[HOME\+opt-in\]/);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.all}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the no-store refusal names the opt-in instead of silently taking it", () => {
    const { root, cwd } = scratch();
    try {
      const r = runEnv(cwd, ["--unset=HOME", "F_HOME"], ["v"]);
      expect(r.code).not.toBe(0);
      expect(r.err).toMatch(/F_HOME_OPT_IN/);
      expect(r.err).toMatch(/F_HOME=/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("`f --version` answers with no store; `f help` answers AND says there is no store", () => {
    // --version reads package.json, so refusing it would be theatre. help lists
    // nothing and must say why: an empty list alone reads as "nothing installed".
    const { root, cwd } = scratch();
    try {
      const v = runEnv(cwd, ["--unset=HOME", "F_HOME"], ["--version"]);
      expect(v.code, `expected success: ${v.all}`).toBe(0);
      expect(v.out.trim()).toMatch(/^\d+\.\d+\.\d+$/);

      for (const args of [[], ["help"], ["--help"], ["-h"]]) {
        const h = runEnv(cwd, ["--unset=HOME", "F_HOME"], args);
        expect(h.code, `${JSON.stringify(args)}: expected success: ${h.all}`).toBe(0);
        expect(h.out, `${JSON.stringify(args)}`).toMatch(/^f v\d+/);
        expect(h.err, `${JSON.stringify(args)}`).toMatch(NO_STORE);
        // The listing is empty because there is no store, and it must not name the
        // account store it declined to use — that is the difference between "no
        // store" and "a store you did not ask for".
        expect(h.out).not.toContain(join(ACCOUNT_HOME, ".f"));
        expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${h.all}`).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("hole (ii): an absolute HOME with no store is not seeded in silence", () => {
  it("a fresh store is announced when an account store exists elsewhere", () => {
    // Measured on main: exit 0, 0 bytes of stderr, and a seeded store — while
    // ACCOUNT_STORE held a populated config. HOME stays authoritative: the store IS
    // created where HOME says, and the caller is told, with the F_HOME to use
    // instead. If this box has no account store there is nothing to be silent about.
    const { root, cwd } = scratch();
    const home = join(root, "fresh-home"); // exists, contains NO .f
    mkdirSync(home, { recursive: true });
    try {
      const r = runEnv(cwd, [`HOME=${home}`, "F_HOME", "F_HOME_OPT_IN"], ["--version"]);
      expect(r.code, `expected success: ${r.all}`).toBe(0);
      expect(existsSync(join(home, ".f", "f.config.json")), `not seeded: ${r.all}`).toBe(true);
      if (accountStoreExists) {
        expect(r.err, `silent empty store: ${r.all}`).toMatch(NOTICE);
        expect(r.err).toMatch(/account store/i);
        expect(r.err).toMatch(/F_HOME=/);
        // The answer on stdout is untouched: the notice goes to stderr so a caller
        // that only wants the version is not handed prose.
        expect(r.out).toMatch(/^\d+\.\d+\.\d+/);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a HOME that already has a store is never nagged about it", () => {
    const { root, cwd } = scratch();
    const home = join(root, "used-home");
    mkdirSync(join(home, ".f"), { recursive: true });
    const seeded = JSON.stringify({ ucks: [] }) + "\n";
    writeFileSync(join(home, ".f", "f.config.json"), seeded);
    try {
      const r = runEnv(cwd, [`HOME=${home}`, "F_HOME", "F_HOME_OPT_IN"]);
      expect(r.code, `expected success: ${r.all}`).toBe(0);
      expect(r.all, `nagged an existing store: ${r.all}`).not.toMatch(NOTICE);
      // Idempotent: seeding never clobbers what is already there.
      expect(readFileSync(join(home, ".f", "f.config.json"), "utf8")).toBe(seeded);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a no-store run creates nothing anywhere (the seed is skipped, not just unannounced)", () => {
    // The C1 state and the C2 mechanism are the same bug seen twice: run() used to
    // call ensureGlobalConfig() before anything could refuse. A run that resolves
    // no store must not seed the account store either.
    const { root, cwd } = scratch();
    const before = accountStoreExists ? readFileSync(ACCOUNT_STORE, "utf8") : null;
    try {
      const r = runEnv(cwd, ["--unset=HOME", "F_HOME"], ["v"]);
      expect(r.code).not.toBe(0);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.all}`).toBe(false);
      if (before !== null) {
        expect(readFileSync(ACCOUNT_STORE, "utf8")).toBe(before);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("regressions: the guards that were already right", () => {
  it("a relative HOME is refused on EVERY command, including the store-less ones", () => {
    // A named-but-unusable home is not "no store": it must not offer the opt-in and
    // it must not be answered by a command that skipped resolution. Measured on
    // main: relative HOME + `f --version` exited 0 while `f store home` on the same
    // env exited 1 — one machine, two answers.
    const { root, cwd } = scratch();
    try {
      for (const args of [["--version"], ["-V"], ["store", "home"], ["v"], []]) {
        const r = runEnv(cwd, ["HOME=relhome", "F_HOME", "F_HOME_OPT_IN"], args);
        expect(r.code, `args ${JSON.stringify(args)}: ${r.all}`).not.toBe(0);
        expect(r.err).toMatch(/relative HOME/i);
        expect(r.err).not.toMatch(/F_HOME_OPT_IN/);
        expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.all}`).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a relative F_HOME is refused, and nothing is written into the cwd", () => {
    const { root, cwd } = scratch();
    try {
      const r = runEnv(cwd, [`HOME=${join(root, "home")}`, "F_HOME=relstore"], ["--version"]);
      expect(r.code, `expected refusal: ${r.all}`).not.toBe(0);
      expect(r.err).toMatch(/F_HOME must be an absolute path/);
      expect(existsSync(join(cwd, ".f"))).toBe(false);
      expect(existsSync(join(cwd, "relstore"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("an absolute F_HOME is used verbatim and never falls back to the cwd", () => {
    const { root, cwd } = scratch();
    const store = join(root, "elsewhere");
    mkdirSync(store, { recursive: true });
    try {
      const r = runEnv(cwd, [`HOME=${cwd}`, `F_HOME=${store}`]);
      expect(r.code, `expected success: ${r.all}`).toBe(0);
      expect(existsSync(join(store, ".f", "f.config.json"))).toBe(true);
      expect(existsSync(join(cwd, ".f"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

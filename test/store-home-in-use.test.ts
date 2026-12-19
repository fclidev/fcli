import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO, "dist", "index.js");
const ACCOUNT_HOME = homedir();

function scratch() {
  const root = mkdtempSync(join(tmpdir(), "f-home-use-"));
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  return { root, cwd };
}

/** Run the built CLI as `env <vars> <node> <cli>`: `NAME=v` assigns, a bare
 *  `NAME` removes (`--unset=NAME`). A removal is spelled out because omitting a
 *  key from a spawn env inherits the RUNNER's value — a different machine per
 *  developer, which is how an "unset HOME" test can pass for the wrong reason. */
function runEnv(cwd: string, env: string[], args: string[] = []) {
  const vars: string[] = [];
  for (const e of env) vars.push(e.includes("=") ? e : `--unset=${e}`);
  const res = spawnSync("env", [...vars, `PATH=${process.env.PATH}`, process.execPath, CLI, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 20000,
  });
  return { code: res.status, out: (res.stdout ?? "") + (res.stderr ?? "") };
}

/** First stdout line of a run. */
const firstLine = (s: string) => s.split("\n")[0].trim();
const NAG = /account store/i;

describe("the store home is the home actually in use", () => {
  it("`f store home` names the store an UNSET-HOME run resolved, and its source", () => {
    // The reportability the canonical probe is missing: with HOME removed the
    // run uses the passwd home, and the caller must be able to SEE that rather
    // than infer "no store" from the absence of $HOME.
    const { root, cwd } = scratch();
    try {
      const r = runEnv(cwd, ["HOME", "USER", "LOGNAME", "F_HOME"], ["store", "home"]);
      expect(r.code, `expected success, got ${r.code}: ${r.out}`).toBe(0);
      expect(firstLine(r.out)).toContain(join(ACCOUNT_HOME, ".f"));
      expect(firstLine(r.out)).toMatch(/\[passwd\]/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("`f store home` reports F_HOME as the source when the override is in play", () => {
    const { root, cwd } = scratch();
    const store = join(root, "elsewhere");
    mkdirSync(store, { recursive: true });
    try {
      const r = runEnv(cwd, [`HOME=${ACCOUNT_HOME}`, `F_HOME=${store}`], ["store", "home"]);
      expect(r.code, `expected success, got ${r.code}: ${r.out}`).toBe(0);
      expect(firstLine(r.out)).toContain(join(store, ".f"));
      expect(firstLine(r.out)).toMatch(/\[F_HOME\]/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("F_HOME set-but-empty is no override: the account store is named, never the cwd", () => {
    const { root, cwd } = scratch();
    try {
      const r = runEnv(cwd, [`HOME=${ACCOUNT_HOME}`, "F_HOME="], ["store", "home"]);
      expect(r.code, `expected success, got ${r.code}: ${r.out}`).toBe(0);
      expect(firstLine(r.out)).toContain(join(ACCOUNT_HOME, ".f"));
      expect(firstLine(r.out)).not.toMatch(/\[F_HOME\]/);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.out}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a set-but-EMPTY HOME resolves through the passwd entry instead of refusing", () => {
    // Measured: HOME="" gives os.homedir() === "" but the passwd entry for uid 0
    // still names /root. 79ab337 refused here, so `HOME= f` and `env -u HOME f`
    // disagreed about the same machine; the answer was available and thrown away.
    const { root, cwd } = scratch();
    try {
      const r = runEnv(cwd, ["HOME=", "F_HOME"], ["store", "home"]);
      expect(r.code, `empty HOME refused: ${r.out}`).toBe(0);
      expect(r.out).not.toMatch(/absolute home/i);
      expect(firstLine(r.out)).toContain(join(ACCOUNT_HOME, ".f"));
      expect(firstLine(r.out)).toMatch(/\[HOME\+passwd\]/);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.out}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("an absolute HOME with no store says so, while an account store exists elsewhere", () => {
    const { root, cwd } = scratch();
    const home = join(root, "fresh-home"); // exists, contains NO .f
    mkdirSync(home, { recursive: true });
    try {
      const r = runEnv(cwd, [`HOME=${home}`, "F_HOME"]);
      expect(r.code, `expected success, got ${r.code}: ${r.out}`).toBe(0);
      // HOME stays authoritative: the store is created where HOME says.
      expect(existsSync(join(home, ".f", "f.config.json"))).toBe(true);
      // But the caller is told the store is fresh while the account store exists,
      // so "0 ucks" is not silently mistaken for "no ucks installed".
      if (existsSync(join(ACCOUNT_HOME, ".f", "f.config.json"))) {
        expect(r.out, `silent empty store: ${r.out}`).toMatch(NAG);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a HOME that already has a store is never nagged about it", () => {
    const { root, cwd } = scratch();
    const home = join(root, "used-home");
    mkdirSync(join(home, ".f"), { recursive: true });
    writeFileSync(join(home, ".f", "f.config.json"), JSON.stringify({ ucks: [] }) + "\n");
    try {
      const r = runEnv(cwd, [`HOME=${home}`, "F_HOME"]);
      expect(r.code, `expected success, got ${r.code}: ${r.out}`).toBe(0);
      expect(r.out).not.toMatch(NAG);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("a relative HOME is still refused (regression guard for 79ab337)", () => {
    const { root, cwd } = scratch();
    try {
      const r = runEnv(cwd, ["HOME=relhome", "F_HOME"]);
      expect(r.code, `expected non-zero, got ${r.code}: ${r.out}`).not.toBe(0);
      expect(existsSync(join(cwd, ".f")), `store leaked into cwd: ${r.out}`).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

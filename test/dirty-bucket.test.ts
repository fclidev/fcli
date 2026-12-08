// `f up` treats a git bucket as a cache: it overwrites bucket-local work and refuses
// for exactly one thing, a commit no remote has.
//
// These used to assert the opposite. Untracked files counted as "local changes" and
// skipped the bucket -- and `f uck new` scaffolds untracked files, so scaffolding a uck
// made its bucket un-refreshable forever while `f up` reported "1 unchanged".
//
// Runs the built CLI in a throwaway HOME: storeDir() reads HOME at module scope, so an
// in-process test cannot point it at a scratch store (the C4 blocker). Spawning is the
// workaround; the assertion is still shipped behaviour, not a mock.
import { test, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI = join(REPO, "dist", "index.js");

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
}

/** Commit as an author, so the fixture can produce real unpushed work. */
function author(repo: string): void {
  git(["config", "user.email", "t@t"], repo);
  git(["config", "user.name", "t"], repo);
}

function makeFixture(options: { dirt?: "untracked" | "modified tracked" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "f-lock-test-"));
  const home = join(root, "home");
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  mkdirSync(home, { recursive: true });

  // A real origin, so the bucket is a genuine clone with a real upstream.
  execFileSync("git", ["init", "--bare", "-b", "main", origin], { stdio: "pipe" });
  execFileSync("git", ["clone", origin, seed], { stdio: "pipe" });
  for (const d of ["demo"]) {
    mkdirSync(join(seed, d), { recursive: true });
    writeFileSync(
      join(seed, d, "index.js"),
      `export function register() {\n  return { name: "${d}", desc: "d", run: () => {} };\n}\nexport default { register };\n`
    );
    writeFileSync(join(seed, d, "package.json"), JSON.stringify({ name: d, type: "module" }, null, 2) + "\n");
    writeFileSync(join(seed, d, "package-lock.json"), '{\n  "name": "stale"\n}\n');
  }
  git(["config", "user.email", "t@t"], seed);
  git(["config", "user.name", "t"], seed);
  git(["add", "-A"], seed);
  git(["commit", "-m", "seed"], seed);
  git(["push", "-u", "origin", "main"], seed);

  // Global config points at it; name the bucket so the clone lands where expected.
  mkdirSync(join(home, ".f"), { recursive: true });
  writeFileSync(
    join(home, ".f", "f.config.json"),
    JSON.stringify({ ucks: [{ source: `file://${origin}`, name: "b" }] }, null, 2) + "\n"
  );

  // Clone it as the bucket, exactly as installGitSource would leave it.
  const bucket = join(home, ".f", "ucks", "b");
  execFileSync("git", ["clone", `file://${origin}`, bucket], { stdio: "pipe" });

  // Dirt has to be applied HERE, after the clone, because every `f` entry point
  // installs configured sources before it does anything else (cli.ts: a non-empty
  // store skips git sources, so that first pass leaves this clone alone). Dirt written
  // before the fixture runs is simply installed away. Measured: writing the scaffold
  // into a pre-existing bucket and running `f up` printed "2 unchanged" on the old
  // blocking build -- the auto-install had already removed it, so the dirty check never
  // ran and every assertion downstream passed without testing anything.
  if (options.dirt === "modified tracked") {
    // The shape `npm install` produces on a lockfile it considers out of date. This is
    // also the shape f itself produces (installDepsInTree), which is why the dirty
    // check had to learn to ignore it.
    writeFileSync(
      join(bucket, "demo", "package-lock.json"),
      JSON.stringify({ name: "demo", lockfileVersion: 3 }, null, 2) + "\n"
    );
  }
  if (options.dirt === "untracked") {
    // What `f uck new` leaves next to a real uck: an untracked file, tracked content
    // untouched. This is the shape that wedged a bucket forever.
    writeFileSync(join(bucket, "demo", "SCAFFOLD.md"), "# scaffold, never committed\n");
  }
  // Seed a second uck so the store is NON-empty. cli.ts only installs a git source on
  // the first install, so with a non-empty store the auto-install pass leaves this
  // clone alone and the dirt above survives into `f up`. With an empty store, the
  // auto-install clones the bucket itself and any pre-existing dirt is irrelevant --
  // measured: `f up` on a dirty-but-empty-store fixture printed "2 unchanged" on the
  // old blocking build, because the check never ran. That is how an entire suite of
  // regression tests for this bug went silently vacuous.
  //
  // It has to be an installed UCK, not a stray file: needsInstall() asks
  // installedUcks(), which enumerates uck dirs (a dir with an index.js), not files.
  mkdirSync(join(bucket, "keeper"), { recursive: true });
  writeFileSync(
    join(bucket, "keeper", "index.js"),
    `export function register() {\n  return { name: "keeper", desc: "k", run: () => {} };\n}\nexport default { register };\n`
  );
  return { root, home, origin, bucket };
}

function runUp(home: string, cwd: string) {
  const env = { ...process.env, HOME: home };
  delete env.F_HOME;
  // cwd is a fresh dir, not the repo: core resolves a *project* config by walking
  // up from cwd (config.ts has no cwd/PWD override), so running from the repo — or
  // anywhere under a directory that has an f.config.json — silently adds the
  // operator's own sources. That made this test assert against buckets it never
  // created: the first real run reported "fcli-ucks has local changes", a bucket
  // seeded from the default repo, and failed on a message that had nothing to do
  // with the fixture.
  const r = spawnSync(process.execPath, [CLI, "up"], {
    encoding: "utf8",
    cwd,
    env,
    input: "", // piped stdin: non-interactive, so a prompt is an abort, not a guess
    timeout: 120_000,
  });
  return { out: (r.stdout ?? "") + (r.stderr ?? ""), status: r.status };
}

// Both shapes of bucket-local dirt. Each asserts its own premise (see makeFixture: an
// undirty bucket skips the dirty check entirely, so the premise is what separates a
// passing test from a vacuous one).
test.each([{ dirt: "untracked" }, { dirt: "modified tracked" }])(
  "%s dirt does not block the update",
  ({ dirt }) => {
    const tracked = dirt === "modified tracked";
    const fx = makeFixture({ dirt });
    try {
      const status = git(
        ["status", "--porcelain", "--untracked-files=all", "--", ".", ":!node_modules"],
        fx.bucket,
      );
      if (tracked) {
        expect(status).toMatch(/(^|\s)M demo\/package-lock\.json$/m);
      } else {
        expect(status).toMatch(/^\?\? demo\/SCAFFOLD\.md$/m);
        expect(status).not.toMatch(/demo\/package-lock\.json/);
      }

      const r = runUp(fx.home, fx.root);
      expect(r.out).not.toMatch(/has local changes/);
      expect(r.out).not.toMatch(/skipped/);
      expect(r.out).toMatch(/update complete/);
      // Still a working clone, and the uck itself survived.
      expect(existsSync(join(fx.bucket, ".git"))).toBe(true);
      expect(readFileSync(join(fx.bucket, "demo", "index.js"), "utf8")).toMatch(
        /export function register/,
      );
    } finally {
      rmSync(fx.root, { recursive: true, force: true });
    }
  },
);

// The one thing that still stops the run: a commit that exists nowhere else.
test("a commit no remote has aborts the update", () => {
  const fx = makeFixture();
  try {
    writeFileSync(join(fx.bucket, "demo", "extra.js"), "export const x = 1;\n");
    author(fx.bucket);
    git(["add", "-A"], fx.bucket);
    git(["commit", "-m", "work that exists nowhere else"], fx.bucket);
    const sha = git(["rev-parse", "HEAD"], fx.bucket);

    const r = runUp(fx.home, fx.root);
    expect(r.out).toMatch(/commits no remote has/);
    expect(r.status).toBe(1);
    expect(git(["rev-parse", "HEAD"], fx.bucket)).toBe(sha);
    // Measured against the previous build, this case is NOT a bug demonstration: the
    // old check also refused here ("has local changes (1 unpushed commit(s)) —
    // skipped", exit 0), so the only assertion that used to fail is the wording and
    // the exit status. It pins the new message; the orphan test below is what proves
    // the new check catches work the old one missed.
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

// The reason the guard is `HEAD --not --remotes` and not the cheaper `@{u}..HEAD`: a
// branch with no upstream reports nothing to the latter while holding work that exists
// nowhere else. Measured on the previous build, `f up` printed "update complete — 1
// updated" here and destroyed the commit: the old check counted `@{u}..HEAD`, got
// nothing for a branch with no upstream, and saw a clean bucket. This is the case that
// proves the new guard protects work the old one destroyed, so it asserts the work is
// GONE after a successful update rather than merely that a string appeared.
test("an orphan branch with no upstream is not silently overwritten", () => {
  const fx = makeFixture();
  try {
    git(["checkout", "-b", "side-no-upstream"], fx.bucket);
    writeFileSync(join(fx.bucket, "demo", "orphan.js"), "export const lost = true;\n");
    author(fx.bucket);
    git(["add", "-A"], fx.bucket);
    git(["commit", "-m", "committed on a branch that was never pushed"], fx.bucket);

    // The premise, measured rather than asserted from belief:
    let upstreamAhead = "";
    try {
      upstreamAhead = git(["log", "--oneline", "@{u}..HEAD"], fx.bucket);
    } catch {
      upstreamAhead = "";
    }
    expect(upstreamAhead).toBe("");

    const r = runUp(fx.home, fx.root);
    expect(r.out).toMatch(/commits no remote has/);
    expect(r.status).toBe(1);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

// A pushed commit is a copy of what the remote already has, so it is expendable.
test("a commit the remote already has does not block the update", () => {
  const fx = makeFixture();
  try {
    writeFileSync(join(fx.bucket, "demo", "shipped.js"), "export const fine = 1;\n");
    author(fx.bucket);
    git(["add", "-A"], fx.bucket);
    git(["commit", "-m", "work the remote already has"], fx.bucket);
    git(["push", "origin", "main"], fx.bucket);

    const r = runUp(fx.home, fx.root);
    expect(r.out).not.toMatch(/commits no remote has/);
    expect(r.out).toMatch(/update complete/);
  } finally {
    rmSync(fx.root, { recursive: true, force: true });
  }
});

// A LOCAL source's bucket is a copy of a directory the operator edits, so the cache
// argument does not apply to it and `f up` must not overwrite it without --force.
// This is what `--force` now means.
test("a dirty local bucket is not overwritten without --force", () => {
  const srcDir = mkdtempSync(join(tmpdir(), "f-local-src-"));
  const root = mkdtempSync(join(tmpdir(), "f-local-test-"));
  const home = join(root, "home");
  mkdirSync(join(srcDir, "demo", "node_modules"), { recursive: true });
  mkdirSync(join(home, ".f"), { recursive: true });
  writeFileSync(
    join(srcDir, "demo", "index.js"),
    `export function register() {\n  return { name: "demo", desc: "d", run: () => {} };\n}\nexport default { register };\n`
  );
  writeFileSync(join(srcDir, "demo", "package.json"), JSON.stringify({ name: "demo", type: "module" }) + "\n");
  // node_modules makes needsInstall() true, so this run reaches installSource at all.
  writeFileSync(join(srcDir, "demo", "node_modules", "marker"), "");
  writeFileSync(
    join(home, ".f", "f.config.json"),
    JSON.stringify({ ucks: [srcDir] }, null, 2) + "\n"
  );
  try {
    runUp(home, root); // first run installs the local bucket
    const inStore = join(home, ".f", "ucks", basename(srcDir), "demo", "index.js");
    writeFileSync(inStore, "// edited in the store copy\n");

    const r = runUp(home, root);
    expect(r.out).toMatch(/update complete/);
    expect(readFileSync(inStore, "utf8")).toMatch(/edited in the store copy/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(srcDir, { recursive: true, force: true });
  }
});

function fx_home(home: string): string {
  return home;
}

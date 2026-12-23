# AGENTS.md

Guidance for AI agents (and humans) working in this repo. Read this before
editing. The `README.md` is the *user* doc; this is the *maintainer* doc.

## What this is

`f` is a token-efficient CLI for LLMs. The npm package is **`@fcli.dev/f`**;
the installed command is **`f`**. Core is a small zero-runtime-dependency
TypeScript bundle. Functionality units are **ucks** — separate modules loaded
from a store at runtime. Core stays minimal; everything else is a uck.

- **Language:** TypeScript, ESM (`"type": "module"`), Node >= 20.
- **Build:** `tsup src/index.ts --format esm --out-dir dist` (single bundle at
  `dist/index.js`). `npm run build` / `npm run prepare` run it.
- **Check:** `npm run typecheck` (tsc --noEmit), `npm run test` (vitest —
  currently no tests). `npm run dev` runs from source via tsx.

## The golden rule: core stays minimal

Do **not** add runtime dependencies to core. Core's only runtime imports are
`node:` builtins. If a feature needs a third-party lib (e.g. `jsonpath-plus`
for the `config` uck), the dependency lives **in the uck's own
`package.json`**, never in this repo's `package.json`. Core's
`package.json` `dependencies` should stay empty (devDependencies are fine).

If you're tempted to add a dep or a big file to `src/`, stop: it probably
belongs in a uck in the `fcli-ucks` repo, not here.

## Layout

```
src/index.ts      # entry: import { run } from "./cli.js"; run(process.argv.slice(2))
src/cli.ts        # run(): seed config, populate store, load ucks, dispatch
src/types.ts      # Uck, UckContext, UckModule, UckSource, FConfig (the contracts)
src/config.ts     # DEFAULTS_REPO, global/project f.config.json read+merge
src/store.ts      # ~/.f/ucks/<bucket>/ install (a git bucket IS its clone) + shadowing
src/registry.ts   # load uck modules (store + node_modules), call register()
src/help.ts       # f help output
src/update.ts     # f up: force re-fetch all sources
```

`dist/` is generated (gitignored, `files: ["dist"]` for npm). Never edit
`dist/` by hand — change `src/` and rebuild.

## The uck contract (src/types.ts)

**The normative contract lives in `CONTRACT.md` in the `fcli-ucks` repo**
(github.com/fclidev/fcli-ucks) — read it before changing loader/dispatch
behavior. Summary:

A uck module (`<dir>/index.js`) exports:

```js
export function register(ctx) {
  // ctx: { fVersion, self }
  return {
    name: "myuck",               // required; the `f myuck` command; one per dir (G10)
    desc: "terse, one line",     // capped at 120 chars by the loader (G2)
    about?: "longer usage",      // printed by core's bare --help interception (G8)
    minF?: "0.3.0",              // minimum f version; core warns on mismatch (G1)
    run: (argv, args, ctx) => {  // args._ = remaining CLI args; ctx has registry + ctx.uck(name)
      // may return void|number (number -> process.exitCode, G3) or throw
    },
    // argv?: (argv) => args     // optional custom arg parser
  };
}
export default { register };
```

`register()` runs once at load; `run()` runs per invocation. **One uck per
directory** (a multi-uck `register()` returns only its first entry, with a
warning). Invalid ucks (missing `name`/`run`) are skipped with a console
error, not fatal. Exit contract: failure = throw or non-zero
`process.exitCode`, never a quiet `exit(0)`/return.

Peer APIs (e.g. `creds.credsApi`, `credentialProvider`) are documented in
CONTRACT.md §5–§7. Peers classify creds errors **structurally**
(`CredsError.kind`, `credsApi.version >= 1`), never by message text.

## Key invariants — don't break these

1. **Nested store, provenance by construction.** The store is
   `~/.f/ucks/<bucket>/`. `<bucket>` is the *source* name: the repo basename for
   git, path basename for local, or an explicit `name` on the source object. The
   path tells you where each uck came from. `sourceBucket()` in `store.ts` is the
   single source of truth for this.

   **For a git source the bucket directory is the clone itself** — it contains
   `.git/` and the repo's own layout, not a flattened pile of uck dirs. So a uck
   lives at `~/.f/ucks/<bucket>/<path inside the repo>/index.js` at any depth,
   and `findUckDirs()` walks the working tree to find them. A bucket with no
   `.git` is a local source (or a pre-clone leftover) and keeps the older
   one-level rule: `~/.f/ucks/<bucket>/<name>/index.js`.

   This replaced a copy model that stored a repo's *contents* loose in the bucket
   directory. That lost the repo: it had no `.git` (so no history, no `origin`,
   and `f up` had to re-download), it could not hold a root-level uck or one
   nested deeper than one level, and a `.gitmodules` entry arrived as an inert
   file with an empty directory where the uck should be.

2. **Shadowing: later source wins.** `resolvedUcks()` applies shadowing — if
   two buckets define the same uck name, the later one (project config after
   global) loads. Both stay in the store; only the later registers.

3. **Core never depends on ucks.** Core loads ucks from the store /
   node_modules; it does not import any uck. Ucks may import each other and
   use the full Node runtime (no sandbox).

4. **A uck that is installed but cannot load never reports as "unknown uck".**
   `registry.ts` collects every refused uck into `UckLoadFailure[]` (see
   `load_failure.ts` for the kinds) and `cli.ts` prints that block on the command
   that needed the uck. The rule is *two states, two messages*: `unknown uck`
   means not in the store, `is installed but …` means it is and something else is
   wrong. Do not merge them — the merge is fcli#6, where three agents read a
   missing dependency as a wiped store. The hint's command must END the line (see
   `repairHint`): a trailing parenthetical wraps in a terminal and reaches the
   shell as argv. Also do not make the exit code vary by failure kind: a load
   failure where the uck was typed always exits 1, and assigning 0 there clobbers
   the code core's `run()` catch already set (stdout-drain C5).

5. **`getFVersion()` matches on `bin.f`, not the package name** (see cli.ts).
   If you rename the package again, the version detection still works — keep
   it name-agnostic.

6. **Config keys.** `f.config.json` uses the `ucks` array. `readConfigFile`
   also accepts legacy `extensions` for back-compat — keep that tolerant.

7. **The store home is a state the caller can see** (`resolveStoreHome` in
   `config.ts`, fcli#13). Precedence: `F_HOME` (non-empty, verbatim) → absolute
   `HOME` → **no store**. A `HOME` that names nothing (unset or empty) is a no-store
   run: it refuses, creates nothing, and reaches the account home only through an
   explicit `F_HOME_OPT_IN=1`. Do not "fix" this by falling back to
   `os.homedir()`/passwd — that is what made `env -u HOME` a probe whose answer was
   wrong in the plausible direction. A *named-but-unusable* home (relative `HOME` or
   `F_HOME`) is a different state and gets no opt-in. New commands that need no
   store must be added to the allow-list at the top of `run()`; the refusal below it
   covers everything else, so a command added later cannot fall through into the
   seed. `ensureGlobalConfig()` must stay below that refusal, and any seed that
   creates a store while an account store exists elsewhere stays announced.

## Sources (f.config.json `ucks` array)

Each entry is either a bare string or an object:
- **string** — git URL, `github:user/repo`, npm package name, or local path
  (`./`, `../`, or absolute).
- **object** — `{ source, ref?, name?, only?, except? }`. `only`/`except`
  are subset filters for multi-uck repos (`only` wins if both given); `name`
  pins the bucket.

Classification (`sourceKind` in registry.ts): local path → `local`,
`git+`/`https`/`ssh`/`github:`/`git@` → `git`, else `npm`.

**Populate-on-first-run:** a normal `f <uck>` run installs *git* sources only
when the store is empty; local sources always install; npm sources load from
node_modules. `f up` force-refetches everything.

**A git bucket is a cache, not a workspace.** `f up` runs `git fetch` +
`git reset --hard <upstream>` + `git clean -fdx -e node_modules` +
`git submodule update --init --recursive` in it, so edits made inside
`~/.f/ucks/<bucket>/` are discarded, exactly as the copy model's `rm -rf` did.
Do uck work in a clone you made yourself, or edit the store and send it with
`f uck push` — never expect `f up` to preserve a change. Two consequences of the
bucket being a working tree rather than a content dump:

- **`node_modules` is installed per uck after cloning** (the source repo
  gitignores it, so a clone never carries it). `installDepsInTree()` runs `npm i`
  in each uck dir that has a `package.json` and no `node_modules`.
- **ESM ucks get a `package.json` with `"type": "module"` written into them**
  (`ensureModuleMarkers()`). `import()` decides a file's module type from the
  nearest `package.json`, and in the copy store each uck dir was self-contained;
  in a clone, a uck with no `package.json` and none at the repo root resolves as
  CommonJS and dies at load with "Cannot use import statement outside a module"
  — which surfaces as a per-uck warning and a missing command. The marker is
  untracked, so `git clean` deletes it and the pass must run after every reset,
  not only after a clone.

## Repo topology (where things live)

- **this repo** (`@fcli.dev/f`) — the core, published to npm.
- **`fcli-ucks`** (github.com/fclidev/fcli-ucks) — the *default* ucks (v, w,
  ls, config, creds, uck, skills, providers), published as the
  `@fcli.dev/ucks` npm package. `DEFAULTS_REPO` in `src/config.ts` points at
  the package and is seeded into the global config on first install.
- **`kensand-fcli-ucks`** (forgejo.kensand.net/kensand.net/kensand-fcli-ucks)
  — *personal* ucks. Wired as both a config source (pull) and a `uck` push
  target in the operator's `~/.f`.

Default ucks are **not** in this repo. To change a default uck, edit it in
`fcli-ucks`, not here.

## Publishing

- Publishes to npm via **GitHub Actions trusted publishing (OIDC)** on a `v*`
  tag — see `.github/workflows/publish.yml`. No `NPM_TOKEN`; auth is the GHA
  OIDC token against a trusted publisher registered on npm for
  owner `fclidev` / repo `fcli` / environment `npm`.
- **The tag must equal `package.json` `version`** — the workflow enforces this
  and fails otherwise. To release: bump `version`, commit, `git tag v<ver>`,
  push the tag.
- `publishConfig.access: public` is required for a scoped package to publish
  publicly.

## Conventions

- Keep output terse (the whole point). No color, no "Done!", no boilerplate.
- Short uck names (`f v` not `f version`).
- Errors: `f: <message>` on stderr, exit 1.
- Don't add a test file unless asked (there are none yet); `npm run test` is
  the vitest entrypoint if you do.
- Commit messages: short imperative subject + optional body, like the existing
  history.

## Quick loop

```
npm run build      # rebuild dist/
npm run typecheck  # tsc --noEmit
npm run dev -- v   # run from source: prints version
```

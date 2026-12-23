# Changelog

All notable changes to the f CLI.

## [Unreleased]

### Fixed
- **`env -u HOME` is a no-store state now, and a fresh store is not seeded in silence**
  (fcli#13). Two holes in the same guard, both measured on the shipped bundle. (i) With `HOME`
  removed `os.homedir()` still resolved the passwd entry, so `env -u HOME f ...` — the canonical
  "there is no store here" probe — exited 0 against the real account store and said nothing,
  which made every refusal path in `fHome()` unreachable through the one invocation used to test
  for a refusal. `HOME` unset or empty is now a named no-store run: it refuses, creates nothing
  anywhere, and the account store is reached only by an explicit `F_HOME_OPT_IN=1`, which reports
  itself as `[HOME+opt-in]`. `f --version` and `f help` still answer (they need no store) and
  `help` prints the reason with the empty list. An empty `HOME` and an unset one now agree; they
  used to disagree about the same machine. (ii) An absolute `HOME` with no store was seeded with
  zero bytes of stderr while a populated store sat elsewhere, so two workers ran against two valid
  stores and neither was told — "0 ucks" read as "nothing installed". `HOME` stays authoritative;
  the seed is announced on stderr with the `F_HOME=` to use instead. A relative `HOME` or
  `F_HOME` is now refused on every command, including the store-less ones: a broken environment
  is not an absent store, and the two messages do not offer each other's remedy.
- **`f store home` is core**: one line naming the store this run uses, who named it
  (`F_HOME` / `HOME` / `HOME+opt-in`), and whether a config exists there. Answered before the
  store is consulted, so it works against an empty or broken store — which is exactly when the
  question gets asked, and what a uck could never do.
- **A uck whose dependencies are missing is reported as broken, not absent** (fcli#6). A uck
  that failed to load was skipped and the operator got `f: unknown uck '<name>'`, so "installed
  but unloadable" — the state one `npm install` fixes — was indistinguishable from "never
  installed". Observed on the fleet: images booted with a pruned `node_modules`, every store uck
  silently gone from `f`'s list, three agents independently concluding the store had been wiped.
  `f <uck>` now prints the uck's directory, the cause Node reported, the missing specifier, and
  the command that repairs it, and exits 1. `f`/`f --version` print one line naming how many
  installed ucks failed and which, so a short list cannot read as an empty store. The
  `unknown uck` message for a genuinely absent uck is unchanged.
- **Load failures are classified, not guessed from prose.** `registry.ts` returns
  `{ ucks, failures }` and the failure carries a `kind` (`missing-dep` / `register` / `import` /
  `malformed`) plus the unresolved specifier, so the repair hint differs by cause: an `npm
  install` for a missing dependency, and "fix the module" for a `register()` that throws. Both
  `ERR_MODULE_NOT_FOUND` and a bundler's `Failed to load url …` count, since the latter is what
  the loader reports when a uck is imported through one.

## [0.4.1]

### Changed
- **`f up` no longer polices store buckets; a bucket is a cache.** Deleted the dirty-bucket
  check and its confirmation prompt (~70 lines of policy) and replaced them with one refusal:
  a bucket holding commits reachable from no remote (`git log HEAD --not --remotes`), which is
  the only thing in a store bucket that is not a copy of something else.
  The old check contradicted `store.ts`, which has refused a local source resolving inside the
  store with "A store bucket is a cache, not an editing surface" -- and it could not enforce its
  own promise either, because the refresh path always runs `git reset --hard` + `git clean -fdx`
  (`installGitSource` never reads its own `force` parameter). The prompt could not prevent the
  destruction; it only let a run bail before the git call rather than after.
  It was also actively breaking stores: it counted UNTRACKED files as local changes, and
  `f uck new` scaffolds untracked files -- so scaffolding a uck made its bucket permanently
  un-refreshable. Every `f up` then skipped it, `--force` could not help because `confirm()`
  returns false on non-interactive stdin (the abort line advised the flag you had just passed),
  and the run still reported "1 unchanged" as if the store were current. The observable failure
  was stale uck code served indefinitely and silently.
  Behaviour change on purpose: `f up` now overwrites bucket-local edits, which was already true
  on every refresh and was previously only avoided by skipping the update.
- **`--force` now means one thing: re-copy LOCAL sources.** A local source's bucket is a copy of
  a directory the operator edits directly, so the cache argument does not apply; without
  `--force` a present local bucket is skipped rather than overwritten mid-edit.
### Fixed
- **`--not --remotes`, not `@{u}..HEAD`.** A bucket on a branch with no upstream -- or whose
  origin moved -- reports nothing to the latter while holding work that exists nowhere else.
  Measured against the previous build: `f up` printed "update complete -- 1 updated" and
  destroyed the commit. The orphan-branch test asserts the work is gone after a successful
  update rather than trusting that a guard exists.

## [0.4.0]

### Changed (breaking, contract v2 — G11)
- **The register-time ctx no longer carries `ucks` or `registry`.** `register()`
  receives `{ fVersion, contractVersion, self }` and nothing else; `run()` is
  unchanged and remains the only place a uck can see a peer. The v1 register-time
  view was partial, and not partial along a stable axis: it tracked load order
  *and* source kind (npm sources merge after the whole store pass), so a store
  uck could never see an npm uck while an npm uck always saw the store. No uck
  could depend on that correctly, and N20a's "feature detection only" rule could
  not fix a property of the loader.
- **`CONTRACT_VERSION` 1 → 2**, per the field's own bump rule (the meaning of an
  existing ctx key changed for code already written). Read it at register time to
  branch; `fVersion` cannot answer interface questions.
- Why absent rather than `Object.freeze({})`: an empty object keeps the v1-documented
  `"creds" in ctx.registry` idiom alive while making it guaranteed-false, which
  degrades a peer read to a fallback reporting "no-store" as "not configured" —
  the same silent-degradation failure `ctx.uck` was deleted for. Absent throws.

### Removed
- `snapshot()` and `UckView` from `registry.ts` — no partial view to snapshot.
  `loadUckModule` / `loadFromNodeModules{,Maybe}` lose their `view` parameter.

### Migration
One grep per bucket; check that each hit is lexically inside `run`:
```bash
grep -rn "ctx\.registry\|ctx\.ucks" --include=*.js . | grep -v node_modules
```
Adoption in the installed buckets was already zero at register time — every peer
site (`fj`, `grocy`, `ha`, `ha-ws`, `skills`, `search`, `gh`) lived in `run`.

### Tests
- New `test/ctx-register.test.ts`: pins the exact register key set, asserts the keys
  are *absent* (not empty), and asserts both v1 idioms throw `TypeError`. Includes
  an end-to-end case proving `run()` still sees every peer — so "delete it from
  register" cannot quietly become "delete it everywhere".
- `test/ctx-contract.test.ts` drops the "register-time view is partial — earlier
  peers only" cases: they asserted a race was working as intended. Retained here as
  a split note; see the file header.

## [0.3.3]

### Added
- `-V` / `--version` flag; works with no ucks installed and no network.
- npm uck sources: `f config add ucks @fcli.dev/ucks` installs the package into the store as a source.

### Fixed
- CI verify step no longer requires ucks or network to check `--version`.

## [0.3.2]

### Fixed
- Pointed `repository` and `bugs` fields at the renamed `fclidev/fcli` repo.
- Updated workflow comments and uck references for the kensand → fclidev rename.

## [0.3.1]

### Added
- **Store lock (C2).** Concurrent `f up` runs now serialize; a lock held by a live process is reported, not stolen.
- **No stdout truncation (C5).** `f` no longer cuts long output; the full stream reaches the caller.
- **Contract versioning.** `contractVersion` field in the ctx; one ctx shape; `ctx.uck` deleted (A1, A2).
- **G8 help interception.** Bare `f <uck>` shows help; falls through when the uck exports no `help`/`about`.
- **G10 one-uck-per-dir.** Enforced in core.
- **First test suite.** 8 test files, 38 tests.

### Fixed
- `f up` no longer reports its own `npm install` as the author's work, blocking the update.
- Store refuses a local source inside the store; reports real content change (C1a).
- Four latent install bugs found during the store-lock work.

## [0.3.0]

### Added
- **Uck contract 1.0.** Pinned in core: G8 help interception, G10 one-uck-per-dir, ctx shape.
- Contract 0.3: pinned the f↔uck contract in core as a prerequisite for 1.0.

## [0.2.5]

- Version bump for the contract 0.3 pin (no behavioural change in core).

## [0.2.4]

### Added
- `f up` now updates the core CLI itself, not just the uck store.

### Fixed
- `f up` protects local work from force-overwrite (dirty-bucket check).

## [0.2.3]

### Changed
- Store: a git bucket is the clone of its repo (no separate metadata dir).
- Dropped the `~/.f/uck-repos` legacy path.

### Fixed
- `df-ext` register crash; dropped self-dependency; package.json fixes.
- CI: publish on Node 24 (npm ≥ 11.5.1 required for OIDC trusted publishing).

## [0.2.2]

- Version bump (no behavioural change).

## [0.2.1]

### Changed
- **Runtime ctx.registry.** No cross-uck access at register time; the full registry is available at run time. Ucks discover each other through the registry, not by importing.

## [0.2.0]

### Added
- Initial tagged release. Token-efficient CLI for LLM agents: a single executable on PATH, commands discovered by running `f`, not declared in a tool schema.

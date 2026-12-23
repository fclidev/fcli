---
title: Install
summary: Install f from npm (or from git for a dev install). What happens on first run.
---

# Install

`f` needs **Node 22.14 or newer**.

## npm

```sh
npm install -g @fcli.dev/f
```

Verify:

```sh
f --version
```

`f --version` (or `f -V`) is answered by core, so it works before the uck store
has been populated. `f v` prints the same string once the default ucks are
installed.

The npm package is `@fcli.dev/f`; the binary it installs is `f`. The published
package trails the source repo by a release - `f --version` tells you which build
you actually have.

## Git install (dev)

```sh
git clone https://github.com/fclidev/fcli.git
cd fcli
npm i        # builds dist/ via the prepare hook
npm link     # puts the `f` command on your PATH
```

## Uninstall a dev install

```sh
npm unlink -g f
```

(run from the clone), or `npm unlink f`.

## What happens on first run

On first run, `f` seeds `~/.f/f.config.json` with the
[`@fcli.dev/ucks`](https://www.npmjs.com/package/@fcli.dev/ucks) npm package as
its only source. The package is the published build of the
[fcli-ucks](https://github.com/fclidev/fcli-ucks) repo - same ucks, delivered
as a versioned npm package instead of a git clone. Override the default source
with the `F_UCKS_REPO` environment variable before the first run (a git URL
still works - the clone flow is unchanged).

Seeding the config is all that first run does - and a seed that *creates* a store
while an account store exists elsewhere is announced on stderr rather than done in
silence, so a fresh `HOME` never quietly becomes a second store. If `HOME` names no
store at all (unset, empty, and no `F_HOME`), nothing is seeded anywhere and `f`
says `f: no store home`; see
[Where the store lives](/docs/config/#where-the-store-lives).

Auto-install fetches git sources
only, and only when the store is empty, so an npm source is not downloaded
until you run `f up`:

```sh
f up         # f: installed @fcli.dev/ucks (0.4.3) → ~/.f/ucks/ucks
f            # config creds search skills uck v
```

Until then `f` prints its version, an empty name grid, and `f: unknown uck` for
every uck name - `f v` included, because that one is a uck; `f --version` is the
form core answers. See [Update](/docs/update/) for what `f up` does. For what
the default bundle contains, see [Builtins](/docs/builtins/);
for the config file itself, [Config](/docs/config/).

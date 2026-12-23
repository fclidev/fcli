---
title: Builtins
summary: Every uck that ships with f - config, creds, search, skills, uck, v - plus the core builtins help and up.
---

# Builtins

What ships in the default bundle, with nothing configured. `f` prints the live
list of names; this page is the same set with details.

## First run

On first run `f` seeds `~/.f/f.config.json` with the
[`@fcli.dev/ucks`](https://www.npmjs.com/package/@fcli.dev/ucks) npm package;
`f up` installs that package into the store. It is the builtins: the published
build of the [fcli-ucks](https://github.com/fclidev/fcli-ucks) repo, one
directory per uck. See [Install](/install/#what-happens-on-first-run).

```sh
f
```

```text
f v0.4.1

config  creds   search  skills  uck     v

f <uck> --help | f search <query>
```

Names only, in the column layout a 6-uck store produces. A name-plus-description
listing grows with the store - measured at 142 tokens for the 6 ucks of a fresh
install against 33 for the whole `f` output - so it is not the default surface.
Read one description with `f <uck> --help`, or get a filtered set with
`f search <query>` - see [Core builtins](#core-builtins).

`help` and `up` are not in that list: they are special-cased in core rather
than ucks in the store - see [Core builtins](#core-builtins).

## v

```sh
f v          # 0.4.1
```

Prints f's own version - the version of the `f` binary, not of the ucks.

`f --version` and `f -V` print the same string, and they are handled in core
rather than by this uck:

```sh
f --version
f -V
```

That matters on a machine where the store has not been populated yet - `f v` is
a uck, so it needs the store, while `f --version` answers on a bare install. See
[Core builtins](#core-builtins).

## config

Edit `f.config.json` with JSONPath. Targets the **project** config by default;
`-g` for the global `~/.f/f.config.json`.

```sh
f config list                      # whole project config
f config -g get ucks               # global config, one path
f config add ucks ./my-uck         # append a source
f config set ucks[0] ./other       # replace by index
f config remove 'ucks[?(@.source=="./old")]'   # remove by filter
```

Values are JSON-parsed (numbers, bools, objects, arrays) or kept as raw
strings. See [Config](/docs/config/) for the file itself.

Other ucks can drive it programmatically: the uck module exports `configApi`
alongside `register`, and its methods take an explicit target (a path,
`"project"`, or `"global"`), so a uck can edit any config file.

## creds

Credentials encrypted at rest, held in memory by a daemon with a TTL.

```sh
f creds unlock [passkey] [--ttl <dur>] # start daemon (default 10m; s/m/h/d/w)
f creds status                         # locked / unlocked + time left, + provider readiness
f creds set prod.db "postgres://…"     # store (no value: stdin, or a no-echo prompt)
f creds get prod.db --secrets          # print; redacted without --secrets
f creds ls                             # list names (provider mirrors hidden)
f creds rm prod.db                     # remove
f creds forget [name…]                 # drop provider mirrors + the miss cache
f creds request <name> [--timeout sec] # block until someone else sets it
f creds waiters                        # open requests, from other terminals
f creds fill [name]                    # prompt + set values for open waiters
f creds providers [--dump|--json]      # providers, their readiness, the discovery payload
f creds files <sub>                    # whole files in the same box
f creds lock                           # stop daemon, zeroize key
```

`request` / `waiters` / `fill` are the cross-terminal pattern: a uck in one
terminal blocks on a credential it does not have, and the human in another
terminal sees the open request (`waiters`) and answers it (`fill`). See
[Credentials](/docs/credentials/).

`--ttl` and `--timeout` take a plain number of seconds or a duration with
`s`/`m`/`h`/`d`/`w` (`45m`, `2h`, `1d6h30m`).

Other ucks reach the same store through the exported `credsApi` (`get` / `set`
/ `ls` / `unlock` / `lock` / `status` / `wait`) - which is how a uck like a
Forgejo client can block on a token instead of failing when the token is
missing.

On a **local miss** `get` consults credential providers - see
[providers](#providers) and [Credentials](/docs/credentials/).

## providers

Credential providers are listed by `f creds providers`. There used to be a
separate `providers` uck; it was folded into `creds` upstream, and the bare name
now answers `f: unknown uck 'providers'`.

```sh
f creds providers            # providers, then their readiness
f creds providers --dump     # the machine-readable discovery payload (--json is the same)
```

A **credential provider** is any uck that exports a `credentialProvider` object
alongside `register()`. `f creds get` asks them on a local miss and mirrors a
hit back into the encrypted store as `mirror:<name>`, so later reads are
offline. With one provider installed (tab-separated rows):

```text
$ f creds providers
myprov	uck:myprov	mirrorTtl:3600s
ok	1 provider(s)
  myprov: ready — fake provider
```

With none - the state on a fresh install, since no default uck is a provider - 
the output is `(no credential providers — a uck exports 'credentialProvider')`
and the exit code is still 0. `f creds status` prints one `providers:` line per
provider instead of the block.

Discovery imports every installed uck and reads the export; nothing
provider-owned runs until a name is looked up. The interface - `resolve`, the
optional `has` / `status` / `mirrorTtlSec`, and the rule that a provider
**throws** rather than returns `null` when it is broken - is normative in
section 5 of `CONTRACT.md` in the
[fcli-ucks](https://github.com/fclidev/fcli-ucks) repo. What `f creds` does with
it is on [Credentials](/docs/credentials/).

## skills

Skills are named pointers to local markdown files - instructions an LLM pulls
into context on demand rather than holding it in every prompt up front.

```sh
f skills                     # list skills (name + path)
f skills ls                  # list skills (name + path)
f skills show <name>         # print a skill's markdown
f skills search <query>      # rank configured skills by relevance
f skills add <name> <path>   # register a skill
f skills rm <name>           # remove a skill
```

`-g` targets the global config, same rule as `config`. First install seeds a
`default` skill pointing at the `default.md` that ships inside the skills uck
- that file is f's own usage guide; read it with `f skills show default`. See
[Skills](/docs/skills/).

## uck

Scaffold ucks, validate them against the contract, and push them from the store
to a git repo. The bucket name is the link: a push target named `mine` mirrors
`~/.f/ucks/mine/`.

```sh
f uck new greet --bucket mine              # scaffold into bucket 'mine'
f uck new greet --bucket mine --desc "say hi"
f search uck                               # find a uck by what it is for
f uck check                                # your own ucks (git-clone buckets)
f uck check greet --all                    # named ucks, every bucket
f uck repo add mine https://…/my-ucks.git [--ref main]
f uck repo ls                              # targets + their store ucks
f uck repo rm mine
f uck push -r mine                         # every uck in bucket 'mine'
f uck push greet ls -r mine                # only these ucks
```

`new` writes a contract-compliant `index.js` + `package.json` pair into a bucket.
The name must be lowercase alphanumerics and dashes. With no `--bucket` it looks
for the first **registered push target** whose bucket is a git clone - a real
repo to commit to - and if there is none it stops and asks for `--bucket` rather
than guessing. A bucket that exists in the store is not enough on its own:
before `f uck repo add`, `f uck new greet` exits 1 with
`no bucket - pass --bucket <name>`.

`check` validates uck dirs against CONTRACT.md. Its default scope is **git-clone
buckets only**, so on a store of plain installs with no `--all` it finds nothing,
prints `check found no uck dirs` to stderr and exits 1. That is the scope rule,
not a broken command: pass `--all` (or `-a`) to include the rest.

`push` rebases by default - it fetches, applies the store's changes as a commit,
and rebases them onto the remote, which keeps history linear. `--no-rebase` takes
the simpler fast-forward-only path instead (fresh clone, store overwrites, push);
`--rebase` forces the default. Neither path ever passes `--force` to `git`, and
authentication is delegated to `git`. See [Update](/docs/update/).

## Core builtins

Four commands are handled in core, before the uck registry is consulted, so
they work even with an empty store:

| Command       | Behavior                                                      |
| ------------- | ------------------------------------------------------------- |
| `f help`      | List every uck name, no descriptions. Also the no-arg `f`.    |
| `f --version` | Print f's version. Also `f -V`.                               |
| `f store home`| Print the store this run uses and **who named it**.           |
| `f up`        | Re-fetch every configured source into the store.              |

`f help`, `f --help`, `f -h`, and bare `f` are the same thing. All four are
handled before the uck registry is consulted, so they answer even with an empty
store - which is exactly why they are core and not ucks. `f up` is the
only routine run that touches the network - see [Update](/docs/update/).

### `f store home`

```sh
f store home
```

```text
/home/u/.f  [HOME] store
```

One line: the store path, then the source that named it in brackets, then whether
a config exists there (`store`, `no store yet`). The source is `F_HOME`, `HOME`,
or `HOME+opt-in`. If an account store exists somewhere else and is not this store,
that goes to stderr.

It exists because `env -u HOME f ...` is widely used as a "there is no store here"
probe and never was one: with `HOME` removed the account entry still resolves, so
the run silently used a real store and printed nothing about it. The honest form of
that question is asked directly now, and it answers against an empty or broken
store - which a uck could not do, since a wrong store home is what breaks the uck
loader. See [Config - Where the store lives](/docs/config/#where-the-store-lives).

`f search` is **not** in that table: it is an ordinary uck in the default bundle,
not core code. Ranking is the part of discovery most likely to need tuning, and a
uck ships without an f release. Unlike `help` and `up` it has nothing to answer
with on an empty store, so it does not need core's guarantee. Matching is by
substring and word prefix, so it is predictable rather than fuzzy - a typo does
not match. See [fcli-ucks](https://github.com/fclidev/fcli-ucks).

## Where they live

The six ucks above are ucks like any other: plain `index.js` files in a repo
you could fork, not code compiled into the binary. What makes them builtin is
that they arrive automatically - the default source is seeded into the global
config and `f up` installs it. Adding your own ucks is the same mechanism
pointed at a different source: see [Ucks](/docs/ucks/) and
[Config](/docs/config/).

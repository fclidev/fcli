---
title: Config
summary: "f.config.json lists uck sources and skills. Two levels merge: global and project. Edit with f config."
---

# Config

`f.config.json` lists where ucks come from and which skills are available.
Two levels are merged:

- **Global** `~/.f/f.config.json`: the defaults baseline (seeded on first
  install).
- **Project** `f.config.json` (nearest from cwd, up to six directories): adds
  more on top.

```json
{
  "ucks": [
    "@fcli.dev/ucks",
    "./my-local-uck",
    { "source": "github:user/repo", "ref": "main" }
  ],
  "skills": [{ "name": "git-flow", "path": "~/.f/skills/git-flow.md" }]
}
```

Only `ucks` is read by core: it is the list of sources. `skills` is read by the
`skills` uck, and anything else you put in the file is left alone for other
ucks to use - the config is a shared JSON document, not a fixed schema.

## Where the store lives

The store is one directory: `<home>/.f`, holding `f.config.json` and `ucks/`.
Which `<home>`, and who decided, is resolved in this order:

1. **`F_HOME`** - used verbatim, when non-empty. A set-but-empty `F_HOME` is no
   override at all.
2. **`HOME`**, when it is an absolute path - even if that directory holds no
   store. If seeding a store there happens while an account store exists
   elsewhere, `f` says so on stderr and names the `F_HOME=` to set instead; it
   does not move your store.
3. **Nothing.** If `HOME` is unset or empty and `F_HOME` is not set, the run has
   **no store**: it says `f: no store home: ...` and exits 1, and it creates
   nothing anywhere. `f --version` and `f help` still answer, because they need no
   store.
4. **`F_HOME_OPT_IN=1`** - with `HOME` unset or empty, this resolves the account
   home (the `/etc/passwd` entry for the numeric uid, falling back to
   `os.homedir()`). `f store home` then reports the source as `HOME+opt-in`, so a
   store you opted into is never mistaken for one `HOME` named.

A relative `HOME` or a relative `F_HOME` is refused outright: the store would
resolve inside the current directory, where the project-config walk re-loads it on
every later run - which looks exactly like "the store lost all its ucks".

Why step 3 refuses instead of guessing: `env -u HOME f ...` was used as a "there is
no store here" probe, and under the old rule it silently used the account store -
`os.homedir()` resolves the passwd entry without `HOME`. A probe whose answer is
wrong in the direction of *plausible* is worse than no probe, so a missing `HOME`
is now a state you can see, and the account store is a thing you ask for. Ask
directly with `f store home`.

## Uck sources

A source can be:

- **An npm package**: `@scope/name` (optionally `@scope/name#<version>` to
  pin). `f` downloads the tarball with `npm pack` and installs it as a store
  bucket; the package's `dist/` uck directories are loaded directly, so no
  surrounding `npm i` is needed. The seeded default (`@fcli.dev/ucks`) is this.
- **A repo**: a git URL (`https://`, `ssh://`, `git+https://`), `github:user/repo`
  or `git@host:user/repo`. It is cloned into the store and expands to every uck
  directory inside it, at any depth.
- **A local path**: `./my-uck` or `/abs/path`: one uck, or a directory of
  them.
- **An object**: `{ "source": "…", "ref": "branch", "name": "bucket" }`.
  `ref` is a git branch/tag (git sources only); `name` forces the bucket name.

Object fields:

- `ref` - branch or tag to check out (git sources).
- `name` - the store bucket. Defaults to the repo/path basename; set it when
  two sources would otherwise collide, or when you want a stable name that
  isn't the repo's.
- `only` / `except` - subset filters, below.

Each source becomes a bucket under `~/.f/ucks/`. A git bucket is the clone of
that repo; a local bucket is a copy. See [Ucks](/docs/ucks/) for the store.

### Selecting a subset of a repo

A repo source can be filtered to install only some of its ucks:

```json
{
  "ucks": [
    { "source": "github:org/many-ucks", "only": ["creds", "ls"] },
    { "source": "github:org/many-ucks", "except": ["experimental"] }
  ]
}
```

- `only: [...]` - install just these uck names (whitelist).
- `except: [...]` - install everything except these (blacklist).
- If both are given, **`only` wins**.
- Sources are **independent**: each installs whatever its own filter allows.
  You can point two entries at the same repo with different subsets and get
  the union - or pin a curated set with `only`.

### Skills

The `skills` array registers markdown files by name:

```json
{ "skills": [{ "name": "git-flow", "path": "~/.f/skills/git-flow.md" }] }
```

Managed with `f skills add` / `f skills rm`; ucks can also export skills that
need no entry at all. See [Skills](/docs/skills/).

## f config

The `f config` uck edits `f.config.json` with JSONPath. It targets the
project config by default - creating one in cwd if none exists; `-g` for
the global one.

```sh
f config list                      # whole project config
f config -g get ucks               # global config, one path
f config add ucks ./my-uck         # append a source
f config add ucks '{"source":"github:org/many-ucks","only":["creds"]}'
f config set ucks[0] ./other       # replace by index
f config remove 'ucks[?(@.source=="./old")]'   # remove by filter
```

- Values are JSON-parsed (numbers, bools, objects, arrays) or kept as raw
  strings.
- Other ucks can drive it programmatically: the uck exports `configApi`, whose
  methods take an explicit target (a path, `"project"`, or `"global"`), so a
  uck can edit any config file.

#!/usr/bin/env node
// Post-build assertions about how this site behaves on GitHub Pages, which no part of
// the Astro build or the link checker knows about.
//
// WHAT MOVED OUT OF HERE
//
// This file used to also verify internal links, NAV coverage, frontmatter, heading
// anchors and hashed asset names. Those are gone on purpose: astro-better-link-checker
// fails the build on a broken link or a dangling #fragment (including the /foo.md links
// this file checked by hand), the content schema rejects a missing or stubby summary,
// and route-level assertions catch a page that is not in the sidebar. Keeping a second
// implementation of each would mean two things to update whenever the site changes shape
// — which is precisely how the previous setup came to disagree with itself.
//
// WHAT REMAINS, AND WHY IT IS NOT REDUNDANT
//
// Everything below is about the deployment target rather than the site's content. Astro
// emits valid HTML and correct links while producing a tree that Pages would serve
// wrongly, so nothing in the build would notice these.
//
// Exit 1 on any problem; npm run check runs this after astro build.

import { existsSync, globSync, readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const DIST = join(ROOT, "dist");
const SITE = process.env.SITE_ORIGIN || "https://fcli.dev";

const problems = [];
const fail = (msg) => problems.push(msg);

if (!existsSync(DIST)) {
  console.error(`check: no dist/ — run astro build first`);
  process.exit(1);
}

// Pages runs Jekyll over the published tree without this marker, which rewrites titles,
// breaks the pretty-URL directories and stops copying llms.txt. Invisible locally.
for (const marker of [".nojekyll", "CNAME"]) {
  if (!existsSync(join(DIST, marker)))
    fail(`dist/${marker} missing — Pages deployment would be misconfigured`);
}

// CNAME is the only thing telling Pages that fcli.dev is this site. An empty or wrong
// file still builds a perfect-looking dist/.
if (existsSync(join(DIST, "CNAME"))) {
  const domain = readFileSync(join(DIST, "CNAME"), "utf8").trim();
  if (domain !== new URL(SITE).hostname)
    fail(`dist/CNAME is "${domain}", expected ${new URL(SITE).hostname}`);
}

// A design-rationale comment belongs in a PR body: it explains why the code was written
// this way, usually against what it used to be. Astro copies template comments into
// every page that renders them, so one in a layout ships site-wide and any reader can
// see it in view-source. A short operational note is fine; sentence-like prose past
// RATIONALE_MAX is not. A page that lost its frontmatter block is already unshippable
// (the build fails with InvalidContentEntryDataError), so this does not re-check that.
const RATIONALE_MAX = 120;
const GENERATED_COMMENT = /^(?:astro|vite|prerender|shiki|generator:|eslint|@preserve|!|[#~])/i;

function isRationale(body) {
  if (!body || GENERATED_COMMENT.test(body) || body.length <= RATIONALE_MAX) return false;
  const words = body.split(/\s+/).filter(Boolean);
  // Mostly real words, and either terminal punctuation or a clause, so a glyph rule
  // (--------), a path list or a data dump does not read as an essay.
  const prose = words.filter((w) => /[a-z]{3,}/i.test(w) && !/^[<./\\#\-_|:]+/.test(w)).length;
  const sentence = /[.!?]\s*$/.test(body) || /,\s+/.test(body);
  return sentence && prose >= 12 && prose / words.length > 0.6;
}

const htmlFiles = [];
// The input is mounted at runtime, so no built page contains it. What dist/ can lose is
// the mount: the container, and the button the box must follow to keep it the first tab
// stop.
const SEARCH_MOUNT = /<main id="main"[^>]*>\s*<button[^>]*class="menu"/;
// assets/search.js is loaded as a classic script, so `export` there is a SyntaxError that
// kills the file silently and takes search with it, build green.
const ESM_IN_CLASSIC_SCRIPT = /(^|[\s;])export\s/;
// The hero headline breaks into two block spans with a literal space between the tags, and
// page text (llms.txt headings, the accessible name) is read from tags joined by a space:
// drop that space and "interface" glues to "for", swap it for <br> and a newline does it.
const HERO_TITLE = /<h1 class="hero-title"><span>[^<]*<\/span> <span>[^<]*<\/span><\/h1>/;
const HERO_PAGE = "/index.html";
// style.css is copied to dist/ verbatim, so nothing in the build reads it. These are the
// rules the headline's size and weight come from: UA h1 defaults inherit into the two
// spans, so a lost rule makes the hero taller with the build green.
const HERO_CSS = [
  /\.hero-title,\s*\.hero-title > span\s*\{[^}]*font-size:\s*clamp\(2\.1rem, 4\.6vw, 3\.15rem\)/,
  /\.hero-title,\s*\.hero-title > span\s*\{[^}]*font-weight:\s*700/,
  /\.hero-title,\s*\.hero-title > span\s*\{[^}]*line-height:\s*1\.08/,
  /\.hero-title,\s*\.hero-title > span\s*\{[^}]*letter-spacing:\s*-0\.035em/,
  /\.hero-title,\s*\.hero-title > span\s*\{[^}]*display:\s*block/,
  /\.hero-title\s*\{[^}]*margin:\s*0 0 0\.9rem/,
];
// Narrow screen override, inside the @media block that holds it.
const HERO_CSS_NARROW = /\.hero-title,[\s\S]*?\.hero-title > span\s*\{[^}]*font-size:\s*1\.9rem/;

// The error page is a real HTML file and gets the same head/asset checks as every page,
// but it is deliberately absent from search.json and llms.txt, so it is counted apart.
const ERROR_PAGE = "404.html";
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith(".html")) htmlFiles.push(full);
  }
})(DIST);

for (const file of htmlFiles) {
  const html = readFileSync(file, "utf8");
  const url = "/" + file.slice(DIST.length + 1).replaceAll("\\", "/");

  // Scope is <main>: the toc and sidebar are chrome and their h2s are intentional.
  const main = /<main id="main">([\s\S]*?)<\/main>/.exec(html)?.[1];
  if (main === undefined) fail(`${url}: no <main> — heading check cannot run`);
  else {
    if (!SEARCH_MOUNT.test(html))
      fail(`${url}: no search mount — <main id="main"> must open with the .menu button`);
    const h1s = [...main.matchAll(/<h1\b/g)];
    if (h1s.length !== 1)
      fail(`${url}: ${h1s.length} <h1> in <main>, expected exactly 1`);
    if (url === HERO_PAGE) {
      const hero = /<header class="hero">([\s\S]*?)<\/header>/.exec(html)?.[1];
      if (hero === undefined)
        fail(`${url}: no <header class="hero"> — nothing carries the headline`);
      else if (!HERO_TITLE.test(hero))
        fail(`${url}: hero headline is not two block spans with a space between them — page text reads it glued or broken`);
    }
  }

  // Heading levels must ascend one at a time.
  let prev = 0;
  for (const m of main === undefined ? [] : main.matchAll(/<h([1-6])\b/g)) {
    const level = +m[1];
    if (prev && level > prev + 1) {
      fail(`${url}: h${level} directly under h${prev} — skipped a heading level`);
      break;
    }
    prev = level;
  }

  // Head contract: "f - <page>" plus these tags, on every page, absolute URLs only.
  const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "";
  if (!/^f\s+\S/.test(title))
    fail(`${url}: <title>${title}</title> — expected "f - <page>"`);
  if (!/<meta property="og:url" content="[^"]+"/.test(html))
    fail(`${url}: no og:url`);
  if (!/<meta name="twitter:title" content="[^"]+"/.test(html))
    fail(`${url}: no twitter:title`);
  if (!/<meta name="twitter:description" content="[^"]+"/.test(html))
    fail(`${url}: no twitter:description`);
  if (!/<html lang="[a-z]/.test(html)) fail(`${url}: <html> has no lang`);
  const canonical = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1];
  if (!canonical) fail(`${url}: no canonical`);
  else if (!canonical.startsWith(`${SITE}/`))
    fail(`${url}: canonical is not an absolute ${SITE} URL — ${canonical}`);

  // Pages serves the published root directly, so hand-written asset paths must be
  // root-absolute. Relative ones work at / and 404 at /foo/.
  for (const m of html.matchAll(/<(?:link|script)[^>]*\b(?:href|src)="([^"]+)"/g)) {
    const ref = m[1];
    if (ref.startsWith("/")) {
      if (!existsSync(join(DIST, ref))) fail(`${url}: asset not in dist/ — ${ref}`);
    } else if (!/^(https?:|data:)/.test(ref)) {
      fail(`${url}: relative asset reference breaks at depth — ${ref}`);
    }
  }

  // Empty description/og:description used to ship unnoticed: the layout rendered both
  // from one argument, and dropping that argument left every page with a blank snippet
  // while every other check stayed green.
  if (!/<meta name="description" content="[^"]+"/.test(html))
    fail(`${url}: empty meta description`);
  if (!/<meta property="og:description" content="[^"]+"/.test(html))
    fail(`${url}: empty og:description`);

  // app.js reads the global search.js defines, so both tags must ship, in that order.
  const scripts = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
  const at = (f) => scripts.indexOf(`/${f}`);
  if (at("search.js") < 0 || at("app.js") < 0)
    fail(`${url}: loads ${scripts.join(", ") || "no scripts"} — search needs /search.js and /app.js`);
  else if (at("search.js") > at("app.js"))
    fail(`${url}: /app.js loads before /search.js — searchCore would be undefined`);

  for (const m of html.matchAll(/<!--[\s\S]*?-->/g)) {
    const body = m[0].slice(4, -3).trim();
    if (isRationale(body))
      fail(`${url}: ships a design-rationale comment (${body.length} chars): ${body.split("\n")[0].slice(0, 72)}`);
  }

  // og:image is not an <a href>, so the link checker never inspects it. A card pointing
  // at a missing file is a blank share with no error anywhere.
  const ogImg = /<meta property="og:image" content="([^"]+)"/.exec(html)?.[1];
  if (!ogImg) fail(`${url}: no og:image`);
  else if (!ogImg.startsWith(`${SITE}/`))
    fail(`${url}: og:image is not an absolute ${SITE} URL — ${ogImg}`);
  else if (!existsSync(join(DIST, ogImg.slice(SITE.length))))
    fail(`${url}: og:image not in dist/ — ${ogImg}`);
}

// Every content file must still open with its frontmatter delimiter.
const CONTENT = join(ROOT, "src", "content", "pages");
const mdFiles = globSync("**/*.md", { cwd: CONTENT });
if (!mdFiles.length) fail(`no content files under ${CONTENT}`);
for (const rel of mdFiles) {
  const first = readFileSync(join(CONTENT, rel), "utf8").split("\n", 1)[0].trim();
  if (first !== "---") fail(`src/content/pages/${rel}: does not start with ---`);
}

// The site's product claim is that a machine can read it and get the command right, so a
// top-level `f <name>` the binary does not know is a content bug, not a typo.
//
// WHAT COUNTS AS A CLAIM. Only a fenced line at a command position asserts a command:
//   - in an `sh`/`bash`/`console` fence, any line starting `f <name>`;
//   - in any other fence, only a line written `$ f <name>`, which is a transcript of someone
//     actually running it and claims just as much.
// Output printed under a prompt is indented and matches neither, so `f v0.4.1` (the CLI's own
// banner) does not read as a command named `v0`. Prose mentions are not claims either.
//
// AUTHORITIES, and what each can settle:
//   `f --help` (or F_BINARY) - the installed CLI and its live store. Without it most of this
//     check has nothing to say, so it fails the build rather than printing ok; docs.yml
//     installs @fcli.dev/f and runs `f up` to give CI a real, published bundle to check on.
//   the default bundle's manifest - the only thing that can answer "is this a builtin", since
//     any real box's store also holds personal ucks that would vouch for a dropped name.
//   PAGE_FLOORS - what each page documented last time. This is what catches a page leaving
//     the check by reformatting, not just a command being renamed.
// Core's own top-level commands, answered in cli.ts before the uck registry is
// consulted, so no store can vouch for them and no store should be asked to.
// `store` is a WORD, not a command: only `f store home` is core (src/storehome.ts),
// and the name is exempt here because docs/check.js matches one token — a stricter
// check would have to exempt it anyway, and would then be the only place that
// mistakes a subcommand for a uck.
const CORE_TOP = new Set(["help", "up", "store", "--version", "-V", "--help", "-h"]);
const F_BINARY = process.env.F_BINARY || "";

function hasOnPath(cmd) {
  return (process.env.PATH || "").split(":").filter(Boolean).some((d) => existsSync(join(d, cmd)));
}
// The live store's names, from the binary that prints them.
function liveUckNames() {
  if (!F_BINARY && !hasOnPath("f")) return null;
  let out;
  try {
    out = execFileSync(F_BINARY ? process.execPath : "f", F_BINARY ? [F_BINARY, "--help"] : ["--help"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    fail(`cannot run ${F_BINARY || "f"} --help to check documented commands — ${e.message.split("\n")[0]}`);
    return null;
  }
  const grid = out.split("\n").slice(2).join("\n").split("f <uck>")[0];
  const names = new Set(grid.split(/\s+/).filter(Boolean));
  // A store whose ucks failed to load prints a short or empty grid, and then every
  // documented name reads as a content bug. Name the actual fault instead.
  if (names.size < 3) {
    fail(
      `${F_BINARY || "f"} --help lists ${names.size} uck name(s) (${[...names].join(", ") || "none"}) `
        + `— too few to check the docs against; a store with missing dependencies loads no ucks`,
    );
    return null;
  }
  return names;
}
// What the default bundle ships. `f up` installs the npm tarball flat into the bucket; a git
// defaults source keeps the repo's layout, where the manifest sits under dist/.
// F_HOME is a BASE directory — core's fHome() appends `/.f` to it — hence F_HOME_DIR below.
const F_HOME_DIR = process.env.F_HOME ? join(process.env.F_HOME, ".f") : join(homedir(), ".f");
function bundleManifest() {
  const root = F_HOME_DIR;
  for (const man of [
    join(root, "ucks", "ucks", "manifest.json"),
    join(root, "ucks", "ucks", "dist", "manifest.json"),
  ]) {
    if (!existsSync(man)) continue;
    try {
      const names = Object.keys(JSON.parse(readFileSync(man, "utf8")).ucks ?? {});
      if (names.length) return { names: new Set(names), label: man };
    } catch {}
  }
  return null;
}

// Which buckets a documented command may come from, and the contract the docs keep with
// their reader. `f --help` cannot say where a uck was loaded from, so the repo declares it:
// the default bundle, plus any bucket a documented command belongs to. docs.yml installs
// exactly these and the store is compared against the list, so a page's
// `# bucket:<name>/uck` marker is checked against something versioned — renaming or dropping
// a source fails the docs build instead of publishing a command no reader can install.
//
// ONE entry, and it is this project's own package. The docs site depends on nothing outside
// this repo — not a git clone, not another project's command list — so no page may document
// a command that comes from somewhere else. There used to be a personal bucket here because
// docs/recipes.md documented `f fj`; the coupling went the way of the page. A third-party
// uck can still be described in prose, with a link and no command fence for its name, but a
// `f <name>` the default bundle does not ship is a content bug here.
const DOC_UCK_SOURCES = {
  ucks: "@fcli.dev/ucks", // the default bundle: `f up` with no configuration
};
const UCK_ROOT = join(F_HOME_DIR, "ucks");
// The buckets a store actually holds: ~/.f/ucks/<bucket>. No store at all is not a
// contradiction, only a box with nothing installed to compare against.
function storeBuckets() {
  if (!existsSync(UCK_ROOT)) return null;
  try {
    return new Set(
      readdirSync(UCK_ROOT, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name),
    );
  } catch {
    return null;
  }
}
const STORE = storeBuckets();
const DOC_BUCKETS = new Set(Object.keys(DOC_UCK_SOURCES));
const uckNames = liveUckNames();
const BUNDLE = bundleManifest();
{
  // builtins.md and quickstart.md describe the default bundle, so they may name only what it
  // ships. Every other page may name anything the checked box has installed.
  const BUNDLE_PAGES = new Set(["docs/builtins.md", "quickstart.md"]);
  const BUILTIN_NAMES = ["config", "creds", "search", "skills", "uck", "v"];
  // The commands each page documented. A page whose only command is its own scaffolded uck
  // is listed with an empty floor so that coverage stays a decision rather than a gap.
  const PAGE_FLOORS = {
    "docs/builtins.md": BUILTIN_NAMES,
    "quickstart.md": ["search", "config", "up"],
    "install.md": ["up"],
    "examples.md": ["config"],
    "docs/config.md": ["config"],
    "docs/credentials.md": ["creds"],
    "docs/skills.md": ["skills"],
    "docs/update.md": ["uck"],
    "docs/extend.md": [],
  };
  const perPage = new Map();
  const sawCommand = new Set();
  // A page is `sourced` when it tells the reader where the command comes from; see below.
  const note = (rel, name, sourced) => {
    sawCommand.add(rel);
    if (!perPage.has(rel)) perPage.set(rel, new Map());
    const names = perPage.get(rel);
    names.set(name, (names.get(name) || false) || !!sourced);
  };
  for (const rel of mdFiles) {
    const body = readFileSync(join(CONTENT, rel), "utf8");
    // A file showing register() for a name is teaching the reader to build that command, so
    // `f <name>` in the same file is the reader's own uck, not a claim about what ships.
    // SCOPE LIMIT, and it is a known one: this reads the whole file, so a page whose template
    // declares `name: "ddg"` stops checking every `f ddg` on that page. quickstart.md
    // (`f hello`) and extend.md (`f myuck`) need exactly this leniency and pay for it with a
    // name they will never be asked about; examples.md documents a real third-party uck under
    // the same exemption, so its `f ddg` lines are NOT checked here — they are covered by
    // PAGE_FLOORS (the page stays in the scan, and dropping `f config` from it reddens) and by
    // the link checker. Tightening this to "same fence only" was tried and rejected: it fails
    // quickstart.md and extend.md, because those pages run the reader's own uck outside the
    // template's fence, which is what they are supposed to teach.
    const scaffolded = new Set([...body.matchAll(/\bname:\s*["']([\w-]+)["']/g)].map((m) => m[1]));
    let fence = "";
    // Attribution is per command, scoped to the section a reader is actually in, so an
    // unrelated repo link elsewhere on the page cannot exempt a command from the check.
    // Three things vouch for a name, and each has to be about *this* command:
    //   a `bucket:<uck>` marker on the command's own line — the machine-readable form;
    //   the store path `~/.f/ucks/<bucket>/…`, which is f's own provenance layout;
    //   a git source URL, in the command's line or in the heading of its section.
    const BUCKET_MARK = /\bbucket:([\w\/.-]+)/;
    const SOURCE_RE = /~\/\.f\/ucks\/[\w.-]+|https?:\/\/[\w.-]+\/[\w.-]+\/[\w.-]+(?:\.git)?\b|github:[\w.-]+\/[\w.-]+/i;
    let heading = "";
    let blockMark = null; // a bucket marker seen inside the block now being scanned
    for (const line of body.split("\n")) {
      if (line.startsWith("```")) {
        fence = line.slice(3).trim();
        blockMark = null;
        continue;
      }
      if (!fence) {
        if (/^#{1,6}\s/.test(line)) heading = line;
        continue;
      }
      const commandFence = fence === "sh" || fence === "bash" || fence === "console";
      const m = /^(?:\$ )?f\s+([A-Za-z][\w-]*)(?=[\s$])/.exec(line);
      if (!m || (!commandFence && !line.startsWith("$ "))) continue;
      const mark = BUCKET_MARK.exec(line);
      if (mark) blockMark = mark[1];
      // `# bucket:<bucket>/<uck>` names a source, and names it for one command: the uck part
      // has to match, so a stray marker cannot cover a neighbour in the same block. A marker
      // anywhere in a block covers that block's own uck, because a page narrating a workflow
      // repeats the command on nine lines and repeating the citation nine times is noise.
      const uckOf = (v) => v.split("/").pop();
      const bucketOf = (v) => v.split("/").slice(0, -1).join("/");
      const about = (v) => typeof v === "string" && uckOf(v) === m[1];
      const marked = about(mark?.[1]) || about(blockMark);
      // The bucket part has to be one this repo declares and CI installs. A citation to a
      // bucket nobody has is the sloppiest form of what this check exists to catch.
      if (about(mark?.[1]) && !DOC_BUCKETS.has(bucketOf(mark[1])))
        fail(
          `src/content/pages/${rel}: cites \`f ${m[1]}\` as coming from bucket `
            + `'${bucketOf(mark[1])}', which docs/check.js does not declare (DOC_UCK_SOURCES: `
            + `${[...DOC_BUCKETS].join(", ")})`,
        );
      // A bare store path or source URL in the command's own line, or in its section heading,
      // is the prose form of the same citation.
      const cited = SOURCE_RE.test(line) || SOURCE_RE.test(heading);
      note(rel, m[1], marked || cited);
    }
    const names = perPage.get(rel);
    if (names) for (const n of scaffolded) names.delete(n);
  }
  const seenNames = new Set([...perPage.values()].flatMap((m) => [...m.keys()]));
  // The scan is every assertion below. If it resolves nothing they all pass by having
  // nothing to say, which is the state a content round must never publish from.
  if (seenNames.size === 0)
    fail(
      `command-name check found no \`f <name>\` command lines in ${mdFiles.length} content `
        + `files — the scan is broken, not the docs`,
    );
  const unlisted = [...sawCommand].filter((p) => !(p in PAGE_FLOORS)).sort();
  if (unlisted.length)
    fail(
      `command-name check: ${unlisted.join(", ")} document commands but are not in `
        + `PAGE_FLOORS — the check would cover less than the site without saying so`,
    );
  const emptied = Object.keys(PAGE_FLOORS).filter(
    (p) => PAGE_FLOORS[p].length && (perPage.get(p)?.size ?? 0) === 0 && sawCommand.has(p),
  );
  if (emptied.length)
    fail(
      `command-name check sees no command lines in ${emptied.join(", ")} — those pages document `
        + `commands, so their fences no longer read as commands (retagged, or reformatted)`,
    );
  const dropped = [];
  for (const [page, floor] of Object.entries(PAGE_FLOORS)) {
    const have = perPage.get(page) ?? new Map();
    const missing = floor.filter((n) => !have.has(n));
    if (missing.length) dropped.push(`${page} (${missing.join(", ")})`);
  }
  if (dropped.length)
    fail(
      `command-name check no longer sees the commands of ${dropped.join("; ")} — a page stopped `
        + `documenting them, or stopped looking like a command to the scan`,
    );
  for (const [page, names] of perPage) {
    for (const [name, sourced] of names) {
      if (CORE_TOP.has(name)) continue;
      if (BUNDLE_PAGES.has(page)) {
        if (!BUNDLE || BUNDLE.names.has(name)) continue;
        fail(
          `src/content/pages/${page}: a default-bundle page documents \`f ${name}\`, which the `
            + `bundle at ${BUNDLE.label} does not ship`,
        );
        continue;
      }
      // A citation says where a uck comes from; it never vouches for it existing. The live
      // CLI is the authority on existence whenever it answered.
      if (uckNames?.has(name)) continue;
      // With no CLI to ask, a documented source is all there is — and the note below says
      // this check ran without its main authority.
      if (!uckNames && sourced) continue;
      fail(
        `src/content/pages/${page}: documents \`f ${name}\`, which ${F_BINARY || "f --help"} `
          + `does not list as a uck — or name the bucket it comes from, as examples.md does`,
      );
    }
  }
  // The declaration and the store are one contract; see DOC_UCK_SOURCES.
  if (STORE) {
    const missing = [...DOC_BUCKETS].filter((b) => !STORE.has(b));
    if (missing.length)
      fail(
        `docs declare uck sources for ${missing.join(", ")} (${missing
          .map((b) => DOC_UCK_SOURCES[b])
          .join(", ")}), absent from ${UCK_ROOT} — the docs document commands this store `
          + `cannot run; install them (docs.yml does) or drop the declaration`,
      );
  }
  if (!uckNames)
    fail(
      "command-name check cannot resolve commands: no f on PATH and F_BINARY is unset, so every "
        + "documented command went unchecked — install @fcli.dev/f or set F_BINARY",
    );
  if (!BUNDLE)
    fail(
      `command-name check cannot tell what the default bundle ships: no ${join(
        F_HOME_DIR,
        "ucks",
        "ucks",
        "manifest.json",
      )} — run \`f up\` so the builtin scope has an authority`,
    );
}

// app.js and search.js run in every page and neither is parsed by the build, so this is
// the only thing between a typo and a site with no search.
for (const asset of ["app.js", "search.js"]) {
  const shipped = join(DIST, asset);
  if (!existsSync(shipped)) {
    fail(`dist/${asset} missing — every page 404s on it`);
    continue;
  }
  const code = readFileSync(shipped, "utf8");
  const bareCode = code.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
  if (ESM_IN_CLASSIC_SCRIPT.test(bareCode))
    fail(`dist/${asset} uses export in a classic script — the browser discards the file`);
  if (asset === "search.js" && !/return \{ prepare, score, searchPages \}/.test(code))
    fail("dist/search.js no longer exposes prepare, score and searchPages");
  if (asset === "app.js") {
    for (const call of ["searchCore.prepare", "searchCore.searchPages"]) {
      if (!code.includes(call)) fail(`dist/app.js never calls ${call}`);
    }
    if (!/getElementById\("main"\)/.test(code))
      fail('dist/app.js no longer mounts search in getElementById("main")');
  }
}

// The headline's CSS lives in a file no build step parses, so a dropped rule ships quiet.
const heroCss = existsSync(join(DIST, "style.css")) ? readFileSync(join(DIST, "style.css"), "utf8") : "";
if (!heroCss) fail("dist/style.css missing — every page would be unstyled");
else {
  for (const rule of HERO_CSS)
    if (!rule.test(heroCss))
      fail(`dist/style.css no longer carries the hero headline rule ${rule}`);
  const media = [...heroCss.matchAll(/@media[^{]*\{([\s\S]*?)\n\}/g)]
    .map((m) => m[1])
    .find((b) => b.includes(".hero-title"));
  if (!media || !HERO_CSS_NARROW.test(media))
    fail("dist/style.css no longer carries the narrow-screen hero headline size");
}

// search.json is fetched by assets/app.js at the site root; if it is absent or malformed,
// search silently returns nothing at every keystroke.
const searchPath = join(DIST, "search.json");
if (!existsSync(searchPath)) fail("dist/search.json missing — site search is dead");
else {
  try {
    const rows = JSON.parse(readFileSync(searchPath, "utf8"));
    if (!Array.isArray(rows) || !rows.length) fail("search.json is empty");
    for (const r of rows)
      for (const key of ["url", "title", "summary", "body"])
        if (typeof r[key] !== "string" || !r[key])
          fail(`search.json entry ${r.url ?? "?"} has no ${key}`);
    // Every document is indexed except the error page, which must not be findable:
    // indexing it would let a search for a missing page match the page reporting that
    // nothing matched.
    const indexed = htmlFiles.filter((f) => !f.endsWith(ERROR_PAGE)).length;
    if (rows.length !== indexed)
      fail(`search.json has ${rows.length} entries, dist has ${indexed} documents`);  } catch (e) {
    fail(`search.json is not valid JSON — ${e.message}`);
  }
}

// llms.txt is what agents fetch instead of the HTML; a bad file here is invisible in a
// browser and was historically an HTML error page served at that URL.
const llmsPath = join(DIST, "llms.txt");
if (!existsSync(llmsPath)) fail("dist/llms.txt missing");
else {
  const llms = readFileSync(llmsPath, "utf8");
  if (llms.includes("<!DOCTYPE") || llms.includes("<html"))
    fail("llms.txt contains HTML");
  if (!llms.includes(`${SITE}/`)) fail(`llms.txt has no ${SITE} URLs`);
}

if (problems.length) {
  console.error(`check: ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`check: ok — ${htmlFiles.filter((f) => !f.endsWith(ERROR_PAGE)).length} pages`);

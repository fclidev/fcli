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
// top-level `f <name>` the binary does not know is a content bug, not a typo. A name is a
// claim only where the page tells the reader to run it: an `sh`/`bash`/`console` fence, at
// the command position. Subcommands, flags and prose mentions are the uck's own surface and
// change without an f release. Set F_BINARY to the f entry point to check a build rather
// than the installed binary.
const CORE_TOP = new Set(["help", "up", "--version", "-V", "--help", "-h"]);
const BIN_LABEL = process.env.F_BINARY || "f --help";
// The names the default bundle ships, read from the installed source package rather than
// typed here: a machine box carries personal ucks too, and a name set grown by them would
// wave through a typo in a page about the builtins. That package is optional, so it is
// allowed to be absent; what is never allowed is the check below resolving nothing.
function bundledNames() {
  for (const man of [
    join(homedir(), ".f", "ucks", "ucks", "manifest.json"),
    join(homedir(), ".f", "ucks", "ucks", "dist", "manifest.json"),
  ]) {
    if (!existsSync(man)) continue;
    try {
      const ucks = JSON.parse(readFileSync(man, "utf8")).ucks;
      const names = Object.keys(ucks ?? {});
      if (names.length) return new Set(names);
    } catch {
      break;
    }
  }
  return null;
}
function realUckNames() {
  const bin = process.env.F_BINARY;
  try {
    const out = execFileSync(bin ? process.execPath : "f", bin ? [bin, "--help"] : ["--help"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const grid = out.split("\n").slice(2).join("\n").split("f <uck>")[0];
    const live = new Set(grid.split(/\s+/).filter(Boolean));
    // A store that failed to load its ucks prints a short or empty grid, and every
    // documented name would then read as a content bug. Say which one that is.
    if (live.size < 3) {
      fail(
        `${bin || "f"} --help lists ${live.size} uck name(s) (${[...live].join(", ") || "none"}) `
          + `— too few to check the docs against; a store with missing dependencies loads no ucks`,
      );
      return null;
    }
    return live;
  } catch (e) {
    fail(`cannot run ${bin || "f"} --help to check documented commands — ${e.message.split("\n")[0]}`);
    return null;
  }
}
const uckNames = realUckNames();
const BUNDLE = bundledNames();
if (uckNames) {
  // A page naming the default bundle may name only what the bundle ships; a page about any
  // uck may name anything installed. Two scopes, because one store holds both.
  const BUNDLE_PAGES = new Set(["docs/builtins.md", "quickstart.md"]);
  const documented = new Map();
  const pageNames = new Map();
  const onPage = (rel, name) => {
    if (!pageNames.has(rel)) pageNames.set(rel, new Set());
    pageNames.get(rel).add(name);
  };
  for (const rel of mdFiles) {
    const body = readFileSync(join(CONTENT, rel), "utf8");
    // A page that shows a register() for a name is showing the reader how to build
    // that command, so `f <name>` later in the same file is the reader's own uck,
    // not a claim about what ships.
    const scaffolded = new Set(
      [...body.matchAll(/\bname:\s*["']([\w-]+)["']/g)].map((m) => m[1]),
    );
    let fence = null;
    for (const line of body.split("\n")) {
      if (line.startsWith("```")) {
        fence = line.slice(3).trim();
        continue;
      }
      // Only a command fence is an instruction. A `text`/`console` block mixes a prompt
      // with the output under it, and output lines are not commands the reader runs.
      if (fence !== "sh" && fence !== "bash" && fence !== "console") continue;
      // Only a line that starts the fence's command position is a command: the output
      // under a `$ f foo` prompt is indented, and `  f foo --bar` there is not a claim.
      const m = /^(?:\$ )?f\s+([A-Za-z][\w-]*)(?=[\s$])/.exec(line);
      if (!m) continue;
      if (!documented.has(m[1])) documented.set(m[1], rel);
      onPage(rel, m[1]);
    }
    for (const name of scaffolded) {
      documented.delete(name);
      (pageNames.get(rel) ?? new Set()).delete(name);
    }
  }
  // The scan above is the whole guard: if it resolves nothing, every check below passes
  // by having nothing to say. That is the state a content round must never publish from,
  // so a silent empty scan is an error rather than a green run.
  if (documented.size === 0)
    fail(
      `command-name check found no \`f <name>\` command lines in ${mdFiles.length} content files `
        + `— the scan is broken, not the docs`,
    );
  // A green run must mean the scan read the pages, not that it stopped seeing them. The
  // floor is each page's own current set, which moves with a deliberate edit and cannot
  // drop a page out of the check unnoticed.
  const BUILTIN_NAMES = ["config", "creds", "search", "skills", "uck", "v"];
  const PAGE_FLOORS = {
    "docs/credentials.md": ["creds"],
    "docs/recipes.md": ["creds", "fj"],
    "docs/skills.md": ["skills"],
    "docs/update.md": ["uck"],
    "docs/config.md": ["config"],
    "examples.md": ["config"],
  };
  const uncovered = [];
  for (const [page, floor] of Object.entries(PAGE_FLOORS)) {
    const seen = pageNames.get(page) ?? new Set();
    const missing = floor.filter((n) => !seen.has(n));
    if (missing.length) uncovered.push(`${page} (${missing.join(", ")})`);
  }
  if (uncovered.length)
    fail(
      `command-name check no longer sees the command lines of: ${uncovered.join("; ")} — ` +
        `either the fence stopped being a command fence or the page renamed its commands`,
    );
  for (const page of BUNDLE_PAGES) {
    const seen = pageNames.get(page) ?? new Set();
    // builtins.md documents all six; quickstart.md shows a working subset and lists the
    // rest in prose, so it only has to keep the ones its own block already shows.
    const floor = page === "quickstart.md" ? ["search", "config", "up"] : BUILTIN_NAMES;
    const missing = floor.filter((n) => !seen.has(n));
    if (missing.length)
      fail(
        `src/content/pages/${page}: the command-name check no longer sees \`f ${missing.join(
          "\`, `f ",
        )}\` in its fenced blocks — a page that stops showing its own commands leaves the guard`,
      );
  }
  for (const [name, rel] of documented) {
    if (CORE_TOP.has(name)) continue;
    if (BUNDLE_PAGES.has(rel) && BUNDLE) {
      if (BUNDLE.has(name)) continue;
      fail(
        `src/content/pages/${rel}: a builtins page documents \`f ${name}\`, which the default `
          + `bundle does not ship (it installs ${[...BUNDLE].sort().join(", ")})`,
      );
      continue;
    }
    if (uckNames.has(name)) continue;
    fail(
      `src/content/pages/${rel}: documents \`f ${name}\` but \`${BIN_LABEL}\` does not list a '${name}' uck`,
    );
  }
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

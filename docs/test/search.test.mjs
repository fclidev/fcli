#!/usr/bin/env node
// Runs the site's own search code — the shipped assets/search.js, plus the render
// function and the mount block from assets/app.js — so a change there cannot go green
// here while broken in the browser. Nothing in this file re-implements the matcher.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const asset = (f) => readFileSync(join(ROOT, "assets", f), "utf8");

const problems = [];
const check = (name, ok, detail = "") => {
  if (!ok) problems.push(`${name}${detail ? ` — ${detail}` : ""}`);
};

/** Run asset source the way a page does: a sloppy-mode classic script, where a
 *  top-level `var` becomes the global the next script reads. */
function runClassic(source, globals, tail = "") {
  const keys = Object.keys(globals);
  return new Function(...keys, `${source}\n${tail}`)(...keys.map((k) => globals[k]));
}

/** One top-level function, braces counted, taken out of an asset by name. */
function topLevelFn(source, name) {
  const at =
    source.indexOf(`async function ${name}(`) >= 0
      ? source.indexOf(`async function ${name}(`)
      : source.indexOf(`function ${name}(`);
  if (at < 0) return null;
  let depth = 0;
  for (let i = source.indexOf("{", at); i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(at, i + 1);
  }
  return null;
}

/** The text between two top-level markers, so a deleted block fails rather than skips. */
function between(source, from, to) {
  const a = source.indexOf(from);
  const b = source.indexOf(to, a + from.length);
  return a < 0 || b < 0 ? null : source.slice(a, b);
}

const FIXTURE = [
  {
    url: "/docs/ucks/",
    title: "Ucks",
    summary: "A home for all the ucks you do not want to write twice.",
    body: "Every uck is a directory with an index.js. Credential providers live here.",
  },
  {
    url: "/docs/credentials/",
    title: "Credentials",
    summary: "f creds stores secrets in an encrypted local vault.",
    body: "The daemon serves creds over a unix socket.",
  },
  {
    url: "/install/",
    title: "Install",
    summary: "Install f with npm.",
    body: "npm i -g @fcli.dev/f puts f on your PATH. Search the docs finds ucks by name.",
  },
];

const core = runClassic(
  asset("search.js"),
  {},
  'return typeof searchCore === "undefined" ? null : searchCore;',
);
if (!core || typeof core.searchPages !== "function") {
  console.error("search.test: assets/search.js defines no searchCore.searchPages");
  process.exit(1);
}
const { prepare, searchPages } = core;
const pages = prepare(FIXTURE);

check(
  "whitespace of every kind is refused",
  [" ", "\n", "\t", "  \t \n "].every((q) => searchPages(pages, q).length === 0),
);
check(
  "the threshold measures the query, not its word list",
  searchPages(pages, " u ", { minChars: 2 }).length === 0 &&
    searchPages(pages, "uck", { minChars: 2 }).length > 0,
);

check("prepare adds the haystack the scorer reads", typeof pages[0].hay === "string");
check(
  "single word returns hits",
  searchPages(pages, "uck").length > 0,
  `got ${searchPages(pages, "uck").length}`,
);
check("one character returns hits", searchPages(pages, "f").length > 0);
check("longer single word returns hits", searchPages(pages, "credential").length > 0);
check(
  "two-word query still works",
  searchPages(pages, "uck index").length > 0 &&
    searchPages(pages, "uck zzzq").length === 0,
);
check("no-match returns nothing", searchPages(pages, "zzqqxx").length === 0);
check(
  "term matches the precomputed haystack, not a single field",
  searchPages(pages, "socket")[0]?.page.url === "/docs/credentials/" &&
    searchPages(pages, "twice")[0]?.page.url === "/docs/ucks/",
);
check("a title match beats a summary match on the same term", searchPages(pages, "uck")[0]?.s === 13);
check("empty query returns nothing", searchPages(pages, "").length === 0);
check(
  "limit is a result count",
  searchPages(pages, "f").length > 1 && searchPages(pages, "f", { limit: 1 }).length === 1,
);
check("a term from any field matches", searchPages(pages, "npm").length > 0);
check(
  "the threshold counts characters not words",
  searchPages(pages, "uck", { minChars: 2 }).length > 0 &&
    searchPages(pages, "u", { minChars: 2 }).length === 0,
);

// The browser side: the shipped mount block and the shipped render function, driven by
// fake DOM objects. If either goes missing from app.js this fails rather than skipping.
const appSrc = asset("app.js");
const renderSrc = topLevelFn(appSrc, "renderSearchResults");
const mountSrc = between(appSrc, "const searchHost", "async function renderSearchResults");
if (!renderSrc || !mountSrc) {
  console.error(
    `search.test: assets/app.js is missing ${renderSrc ? "" : "renderSearchResults "}${!mountSrc ? "the searchHost mount" : ""}`,
  );
  process.exit(1);
}

let fetches = 0;
let attached = null;
const input = { value: "", addEventListener: (type, fn) => (attached = { type, fn }) };
let html = null;
const results = {
  set innerHTML(v) {
    html = v;
  },
  get innerHTML() {
    return html;
  },
};
const mount = {
  className: "",
  innerHTML: "",
  querySelector: (sel) => (sel === "input" ? input : results),
};
let afterMenu = null;
let prepended = null;
const menu = { className: "menu", after: (node) => (afterMenu = node) };
const main = {
  prepend: (node) => (prepended = node),
  querySelector: (sel) => (sel === ".menu" ? menu : null),
};

const globals = {
  document: { getElementById: (id) => (id === "main" ? main : null), createElement: () => mount },
  searchCore: core,
  fetchSearchIndex: async () => {
    fetches++;
    return pages;
  },
  snippet: () => "",
  escapeHtml: (s) => String(s),
};
// The mount block references renderSearchResults the way the page does: as a top-level
// function declaration app.js defines further down, so both run in one scope.
runClassic(`${mountSrc}\n${renderSrc}`, globals);

check(
  "search mounts after the menu button, never before it",
  afterMenu !== null && prepended === null,
);
check(
  "mount carries the input the build gate looks for",
  /type="search"/.test(mount.innerHTML) && /id="search-results"/.test(mount.innerHTML),
);
check("the listener is attached to the input", attached?.type === "input");

async function type(value) {
  input.value = value;
  await attached.fn();
  return html;
}

await type("uck");
check(
  "single word fetches and renders results",
  fetches === 1 && /<ul>/.test(html ?? ""),
  `fetches=${fetches} html=${JSON.stringify(html?.slice(0, 40))}`,
);
await type("");
check("empty input clears the results", html === "", `html=${JSON.stringify(html?.slice(0, 40))}`);
const afterClear = fetches;
await type("");
check("empty input does not fetch", fetches === afterClear, `fetches=${fetches}`);
await type("f");
check(
  "one character fetches and renders",
  fetches === afterClear + 1 && /<ul>/.test(html ?? ""),
  `fetches=${fetches}`,
);
await type("zzqqxx");
check(
  "no-match renders the no-results copy",
  /No matches for/.test(html ?? ""),
  `html=${JSON.stringify(html?.slice(0, 60))}`,
);

if (problems.length) {
  console.error(`search.test: ${problems.length} problem(s)`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`search.test: ok — ${FIXTURE.length} fixtures`);

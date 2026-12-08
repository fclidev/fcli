#!/usr/bin/env node
// scripts/check-core.mjs — core is the dependency graph of src/index.ts, and
// this is what enforces it.
//
// WHY THIS EXISTS. src/ucks/fj-http.ts sat in core for 2 days: 196 lines plus a
// 180-line suite, imported by nothing, and — the part that fooled everyone —
// `npm test` was GREEN on it. A vitest alias let the test file import the module
// directly, so the module had a passing suite, a doc page and a live-verify
// script, while the published tarball never contained a single byte of it. That
// is the failure mode of a whitelist `files` list: **omissions ship silently.**
// `dist/` held one file, `files: ["dist"]` shipped `dist/`, and nothing ever
// compared the artifact against what src/ claimed to be.
//
// WHAT THE GUARD ACTUALLY ASSERTS.
//
//   1. Every module under src/ is reachable from src/index.ts by following
//      static relative imports. Anything unreachable fails loudly, one line per
//      module. Exit 1.
//   2. dist/index.js exists and is built from that graph and nothing outside it.
//      Missing artifact -> exit 2 (a missing artifact is never a pass). Foreign
//      source inside the bundle -> exit 1.
//
// ASSERT 1 IS THE IMPORTANT ONE AND RUNS FIRST ON PURPOSE. A naive "is this
// module in dist?" check PASSES for dead code — tsup tree-shakes a module whose
// exports go unused — so "absent from the bundle" is the *symptom* of
// unreachability and a terrible predicate for it. Reachability is the property;
// the bundle is the echo. Checking the echo first is how this bug gets reported
// as a build problem instead of a dead-code problem.
//
// WHY THERE IS NO INVERTED dist CHECK, AND WHAT CLOSES THE HOLE INSTEAD.
// "Reachable but absent from dist" is not a reliable predicate: the last line of
// src/cli.ts is `export * from "./store.js"`, so store.ts's exports are nominally
// public and reachable, yet re-exporting functions nobody calls legitimately
// shrinks to nothing. Failing on that fires a false alarm at the most
// load-bearing module in core, and a guard that cries once gets ignored. The real
// exposure is narrower — a module shipped via a *separate* entry point, which is
// what fj-http wanted (`dist/fj-http.js`). That cannot be seen in the bundle, so
// it is closed a layer up: `npm run build` declares exactly one entry
// (src/index.ts), `files: ["dist"]` ships whatever that produces, and assert 2
// rejects any source in the bundle that the graph cannot reach. A second artifact
// now requires editing a build script, which shows up in a diff in a way a
// src/ module never did.
//
// HOW TO RUN. Locally: `node scripts/check-core.mjs`. Exit codes: 0 clean,
// 1 the graph is wrong, 2 cannot run the check (no dist/index.js — build first).

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");
const ENTRY_REL = "src/index.ts";
const BUNDLE = join(ROOT, "dist", "index.js");

function isFile(rel) {
  try {
    return statSync(join(ROOT, rel)).isFile();
  } catch {
    return false;
  }
}

/** Every .ts file under src/, as repo-relative posix paths. */
function listSourceModules(dir = SRC, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) listSourceModules(full, out);
    else if (e.isFile() && /\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name))
      out.push(relative(ROOT, full).split(/[\\/]+/).join("/"));
  }
  return out.sort();
}

/**
 * The extensions that mean "a file in this repo" at each call site tsup consults.
 * `./cli.js` on disk is `cli.ts`: TS resolution rewrites the extension and tsup
 * follows that, so this walk has to as well — otherwise it fires a false
 * "unreachable" on code that builds perfectly.
 */
const MODULE_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json"];

/** A specifier written as "./cli.js" whose real file is cli.ts. */
function resolveLocal(fromRel, specifier) {
  // Anchor with a sentinel and strip it: posix.join/posix.resolve treat
  // "src/index.ts" as ABSOLUTE, so a naive posix.resolve gives "/src/cli.js",
  // which escapes ROOT and resolves to nothing in CI.
  const base = posix.relative("/", posix.join("/", posix.dirname(fromRel), specifier));
  // Strip any module extension the specifier already carries, then re-try each.
  // Without this, "./cli.js" is never reduced to the bare stem and cli.ts is
  // never found — which reports every live module as dead. This is the bug that
  // makes an extension-rewriting resolver non-trivial and is worth the comment.
  let stem = base;
  for (const ext of MODULE_EXTS) {
    if (base.endsWith(ext)) { stem = base.slice(0, -ext.length); break; }
  }
  const candidates = [base, stem, ...MODULE_EXTS.map((e) => stem + e)];
  for (const cand of candidates) if (isFile(cand)) return cand;
  for (const cand of [base, stem]) {
    for (const ext of MODULE_EXTS) {
      const idx = posix.join(cand, "index" + ext);
      if (isFile(idx)) return idx;
    }
  }
  return null;
}

/**
 * Static relative import specifiers in one file, deduped.
 *
 * ORDERING IS THE WHOLE TRICK, so it is written out. Comments must be stripped:
 * every header comment in this repo names a path in prose (mine included), and
 * matching raw text would credit a module with an import it does not have —
 * exactly how dead code earns a clean bill of health. But code strings must NOT
 * be blanked before matching: the specifier IS a string, so blanking strings
 * first leaves `from ;`, matches nothing, and reports EVERY module as dead. An
 * earlier draft did that and flagged all ten live modules as orphans.
 *
 * Cost of keeping strings live: a line like `const p = "import './x.js'";` could
 * read as an import. Requiring the clause to stay on one line closes that, since
 * a string literal cannot span newlines without an escape that would break `tsc`,
 * which runs before this.
 *
 * Dynamic/computed imports are reported, never counted as edges: a specifier
 * built from a variable is not statically resolvable, and pretending otherwise
 * would make the graph unfalsifiable.
 */
function localSpecifiers(code) {
  const noBlock = code.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const stripped = noBlock.replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1 ");

  const statics = new Set();
  const dynamic = new Set();

  // import X from "s" | import "./s" | export * from "s" | export { a } from "s"
  for (const m of stripped.matchAll(/\b(?:import|export)([^\n]*)/g)) {
    const clause = m[1];
    const from = /(?:^|\s)from\s*(["'])([^"']+)\1/.exec(clause);
    if (from) {
      if (from[2].startsWith(".")) statics.add(from[2]);
      continue;
    }
    // Bare side-effect import: `import "./x.js"` — no `from`, no `(` (a paren
    // means a dynamic import, handled below).
    if (!/\bfrom\b/.test(clause) && !clause.includes("(")) {
      const bare = /^\s*(?:type\s+)?(["'])([^"']+)\1/.exec(clause);
      if (bare && bare[2].startsWith(".")) statics.add(bare[2]);
    }
  }

  // import(...) — literal target noted, computed target flagged as unresolvable.
  for (const m of stripped.matchAll(/\bimport\s*\(\s*([^)]*)\)/g)) {
    const arg = m[1].trim();
    const lit = /^(["'])([^"']+)\1$/.exec(arg);
    if (lit) {
      if (lit[2].startsWith(".")) dynamic.add(lit[2]);
    } else if (arg) dynamic.add("<computed>");
  }
  // require() of a local path gets the same treatment.
  for (const m of stripped.matchAll(/\brequire\s*\(\s*(["'])([^"']+)\1\s*\)/g)) {
    if (m[2].startsWith(".")) dynamic.add(m[2]);
  }

  return { statics: [...statics], dynamic: [...dynamic] };
}

const modules = listSourceModules();
if (!modules.includes(ENTRY_REL)) {
  console.error(`check-core: entry ${ENTRY_REL} not found under src/`);
  process.exit(1);
}

// ---- assert 1: reachability ------------------------------------------------
const reachable = new Set([ENTRY_REL]);
const dynamicEdges = [];
const queue = [ENTRY_REL];

while (queue.length) {
  const rel = queue.shift();
  const { statics, dynamic } = localSpecifiers(readFileSync(join(ROOT, rel), "utf8"));
  for (const spec of statics) {
    const target = resolveLocal(rel, spec);
    if (target === null) {
      console.error(`check-core: ${rel} imports "${spec}" which resolves to no file in this repo`);
      process.exit(1);
    }
    if (!reachable.has(target)) {
      reachable.add(target);
      queue.push(target);
    }
  }
  if (dynamic.length) dynamicEdges.push({ from: rel, specs: dynamic });
}

const orphans = modules.filter((m) => !reachable.has(m));

if (orphans.length) {
  console.error(
    `check-core: ${orphans.length} module(s) under src/ are DEAD WEIGHT — not reachable from ${ENTRY_REL}:`,
  );
  for (const o of orphans) console.error(`  UNREACHABLE  ${o}`);
  console.error(
    `\nCore is what src/index.ts can reach. A module outside that graph is not shipped\nand not loadable — and it still shows a GREEN suite, because a test can import it\ndirectly. That is exactly how src/ucks/fj-http.ts survived: 196 lines, 12\npassing tests, zero bytes in the published artifact.\n\nFix it by doing ONE of:\n  - git rm the module, and any test that covers only it, or\n  - import it from the graph if core is meant to reach it, or\n  - move it out of src/ — something core cannot reach does not live in core.`,
  );
  process.exit(1);
}

// ---- assert 2: the artifact ------------------------------------------------
const bundleExists = existsSync(BUNDLE);

for (const d of dynamicEdges) {
  console.log(`check-core: note  ${d.from} imports dynamically ${d.specs.join(", ")} — not`);
  console.log(`             statically resolvable, so those targets are not counted as graph edges.`);
}

console.log(`check-core: ${reachable.size}/${modules.length} src module(s) reachable from ${ENTRY_REL}`);
for (const r of [...reachable].sort()) console.log(`  graph  ${r}`);

if (!bundleExists) {
  console.error(
    `check-core: no dist/index.js — run \`npm run build\` first. A missing artifact is\nnot a passing check, so this is exit 2 rather than a skip.`,
  );
  process.exit(2);
}

const code = readFileSync(BUNDLE, "utf8");
// tsup/esbuild name their input files inside the bundle (banner and source-map
// comments). That annotation is the only link from artifact back to source.
const declared = new Set();
for (const m of code.matchAll(/src\/[A-Za-z0-9_./-]+\.ts\b/g)) declared.add(m[0]);

const foreign = [...declared].filter((d) => !reachable.has(d)).sort();
if (foreign.length) {
  console.error(`check-core: dist/index.js is not built from the reachable graph:`);
  for (const f of foreign) console.error(`  FOREIGN  dist/index.js contains ${f}, which src/index.ts cannot reach`);
  console.error(
    `\nIf the graph really changed, rebuild: \`npm run build\`. If something is bundled\nthat core cannot reach, that is dead weight in the shipped artifact — delete it\nor make it reachable, do not relabel it.`,
  );
  process.exit(1);
}

console.log(
  `check-core: ok — dist/index.js is built from the reachable graph (${declared.size} source(s) declared in the bundle)`,
);

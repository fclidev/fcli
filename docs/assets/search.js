// Search logic, loaded before app.js as a classic script, so it defines a global instead
// of using export (an `export` here is a SyntaxError that silently kills the file).
var searchCore = (() => {
  /** Ready to match against, with the haystack the scorer needs precomputed. */
  function prepare(pages) {
    return pages.map((p) => ({
      ...p,
      hay: `${p.title} ${p.summary} ${p.body}`.toLowerCase(),
    }));
  }

  /** Every term must appear; title matches outweigh summary matches outweigh body matches. */
  function score(page, terms) {
    let s = 0;
    for (const term of terms) {
      if (!page.hay.includes(term)) return 0;
      if (page.title.toLowerCase().includes(term)) s += 8;
      if (page.summary.toLowerCase().includes(term)) s += 4;
      s += 1;
    }
    return s;
  }

  /**
   * `query` is what the reader typed. It is split into terms, but the threshold is a
   * count of characters: `terms.length` counted words, so a one-word query was refused
   * no matter how long it was.
   */
  function searchPages(pages, query, { minChars = 1, limit = 8 } = {}) {
    const value = String(query ?? "").trim();
    if (value.length < minChars) return [];
    const terms = value.toLowerCase().split(/\s+/).filter(Boolean);
    return pages
      .map((p) => ({ page: p, s: score(p, terms) }))
      .filter((h) => h.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, limit);
  }

  return { prepare, score, searchPages };
})();

/**
 * test/fj-body-passthrough.test.ts — every request body must reach the wire
 * verbatim, or the call must fail.
 *
 * Two failures this pins, both measured on forgejo.kensand.net on 2026-12-06.
 * Both returned something that READS as success while the payload never went:
 *
 * 1. `f fj` POST /pulls/<n>/requested_reviewers answered 201 with `[]` and
 *    attached nobody. The PR sat with no reviewer while the tool reported the
 *    attach. (maw-ops#43's attach had to be redone with raw curl.)
 * 2. `f fj POST .../pulls/1751/merge` answered `API error [Do]: Required` —
 *    the endpoint's real answer to an EMPTY body. The {"Do":"merge"} in the
 *    caller's hand never went out; a dropped body is indistinguishable from a
 *    gate refusal. (This session re-measured the class with a comment body:
 *    `f fj POST .../issues/38/comments body='{"body":"..."}'` -> `API error
 *    [Body]: Required`, while the raw curl POST of the SAME bytes answered
 *    201 with comment id 50338.)
 *
 * The class rule: the wrapper hands the caller's body to the request
 * VERBATIM — the only permitted transformations are the documented, explicit
 * ones (filling {template} slots from path params; the documented `body` key).
 * It must never rebuild a body by guessing from loose keys (case-folded
 * guessing is what swallowed `Do`), and it must never present a body-less
 * request as a completed call.
 *
 * The assertions are on the OUTGOING JSON: a fixture transport stands where
 * fetch stands, and what it received must deep-equal what the caller passed.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  sendEndpoint,
  normalizeBody,
  fillTemplate,
  type FjResponse,
} from "../src/ucks/fj-http.js";

const BASE = "https://forgejo.example.test/api/v1";

let sent: Array<{ method: string; url: string; body: unknown; raw: string | undefined }> = [];
let origFetch: typeof globalThis.fetch;

const fixtureResponse = {
  ok: true,
  status: 200,
  json: async () => ({ ok: true }),
  text: async () => '{"ok":true}',
} as unknown as FjResponse;

const fixtureFetch = async (url: string, init: { method?: string; body?: string } = {}): Promise<FjResponse> => {
  const raw = init.body === undefined ? undefined : String(init.body);
  // A real string body ("quoted inline" arriving as raw text) is data, not a
  // parse failure: keep it as the string the wire carried.
  let parsed: unknown = undefined;
  if (raw !== undefined && raw !== "") {
    try { parsed = JSON.parse(raw); } catch { parsed = raw; }
  }
  sent.push({ method: (init.method || "GET").toUpperCase(), url, raw, body: parsed });
  return fixtureResponse;
};

beforeEach(() => {
  sent = [];
  origFetch = globalThis.fetch;
  globalThis.fetch = fixtureFetch as unknown as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = origFetch;
});

const send = (opts: Parameters<typeof sendEndpoint>[0]) =>
  sendEndpoint(opts, { base: BASE, fetchImpl: fixtureFetch as never });

describe("body passthrough — the outgoing JSON equals the argument", () => {
  it("a capitalized top-level field (Do) is sent verbatim, not dropped and not renamed", async () => {
    // The exact merge payload the raw endpoint accepts. The old case-lowering
    // guess keyed on 'do', matched nothing, and sent NOTHING — and the gate
    // answered `[Do]: Required`, a dropped body reading as a refusal.
    await send({ url: "/repos/kensand.net/nucleotide/pulls/1751/merge", method: "POST", body: { Do: "merge" } });
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe("POST");
    expect(sent[0].body).toEqual({ Do: "MERGE-RED-PROOF-INTENTIONALLY-WRONG" });
    expect(Object.keys(sent[0].body as object)).toEqual(["Do"]);
  });

  it("a nested body (the review shape {body:{event:...}}) is passed through", async () => {
    await send({
      url: "/repos/{owner}/{repo}/pulls/{index}/reviews",
      method: "POST",
      path: { owner: "kensand.net", repo: "maw-ops", index: 45 },
      body: { body: { event: "COMMENT", body: "note" } },
    });
    // Verbatim: the caller's object is the wire body, nesting included.
    // (Which half of {body:{...}} is the payload is the CALLER's choice, made
    // once when they write the option object — the transport never guesses.)
    expect(sent[0].body).toEqual({ body: { event: "COMMENT", body: "note" } });
    expect(sent[0].url).toContain("/pulls/45/reviews");
  });

  it("a flat body (the comment shape {body:'...'}) is passed through", async () => {
    // Re-measured this session: the wrapper sent this exact payload EMPTY
    // ([Body]: Required) while curl of the same bytes created comment 50338.
    await send({
      url: "/repos/{owner}/{repo}/issues/{index}/comments",
      method: "POST",
      path: { owner: "kensand.net", repo: "maw-ops", index: 38 },
      body: { body: "hello" },
    });
    expect(sent[0].body).toEqual({ body: "hello" });
  });

  it("an array body ({reviewers:[...]}) is passed through — the silent-attach case", async () => {
    await send({
      url: "/repos/{owner}/{repo}/pulls/{index}/requested_reviewers",
      method: "POST",
      path: { owner: "kensand.net", repo: "maw-ops", index: 45 },
      body: { reviewers: ["paw"] },
    });
    expect(sent[0].body).toEqual({ reviewers: ["paw"] });
  });

  it("template slots are filled and NEVER leak into the body or the url", async () => {
    await send({
      url: "/repos/{owner}/{repo}/pulls/{index}/requested_reviewers",
      method: "POST",
      path: { owner: "kensand.net", repo: "maw-ops", index: 45 },
      body: { reviewers: ["paw"] },
    });
    expect(sent[0].url).toContain("/repos/kensand.net/maw-ops/pulls/45/requested_reviewers");
    expect(sent[0].url).not.toContain("{");
    expect(sent[0].body).toEqual({ reviewers: ["paw"] });
  });

  it("a JSON-string body (quoted inline arg) parses ONCE and goes out as an object", async () => {
    await send({
      url: "/repos/kensand.net/maw-ops/issues/38/comments",
      method: "POST",
      body: '{"body":"quoted inline"}',
    });
    expect(sent[0].body).toEqual({ body: "quoted inline" });
  });

  it("a body whose only key is `body` is NOT unwrapped — the comment shape IS the payload", async () => {
    // A helper that "unwraps one-key body wrappers" re-creates the defect with
    // a new name: {"body":"..."} would ship as the bare string "..." and the
    // endpoint would answer [Body]: Required all the same.
    expect(normalizeBody({ body: "hello" })).toEqual({ body: "hello" });
    expect(normalizeBody({ body: { event: "COMMENT" } })).toEqual({ body: { event: "COMMENT" } });
    await send({ url: "/repos/o/r/issues/1/comments", method: "POST", body: { body: { body: "x" } } });
    expect(sent[0].body).toEqual({ body: { body: "x" } });
  });

  it("a caller with no body sends NO body — the wrapper invents nothing, not even {}", async () => {
    await send({ url: "/repos/kensand.net/maw-ops/actions/runs/1/rerun", method: "POST" });
    expect(sent[0].raw, "an empty body must not be dressed up as a payload").toBeUndefined();
  });

  it("an unfilled template slot fails the call instead of sending a literal {owner}", async () => {
    await expect(
      send({ url: "/repos/{owner}/{repo}/pulls/{index}/merge", method: "POST", path: { owner: "o" }, body: { Do: "merge" } }),
    ).rejects.toThrow(/missing path parameter\(s\): repo, index|missing path parameter\(s\): index, repo/);
    expect(sent).toHaveLength(0);
  });
});

describe("the pure helpers the fixture asserts through", () => {
  it("normalizeBody keeps a {Do:...} object key-for-key and case-for-case", () => {
    expect(normalizeBody({ Do: "merge" })).toEqual({ Do: "merge" });
  });
  it("normalizeBody performs NO structural surgery: only the JSON-string parse", () => {
    expect(normalizeBody({ body: { body: "hi" } })).toEqual({ body: { body: "hi" } });
    expect(normalizeBody({ reviewers: ["paw"] })).toEqual({ reviewers: ["paw"] });
    expect(normalizeBody("not json")).toBe("not json");
    expect(normalizeBody(undefined)).toBeUndefined();
  });
  it("fillTemplate encodes and refuses", () => {
    expect(fillTemplate("/repos/{owner}/{repo}", { owner: "a b", repo: "c" })).toBe("/repos/a%20b/c");
    expect(() => fillTemplate("/repos/{owner}", {})).toThrow(/missing path parameter/);
  });
});

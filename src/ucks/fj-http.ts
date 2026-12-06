/**
 * src/ucks/fj-http.ts — the request-body passthrough for API-wrapper ucks.
 *
 * WHY THIS LIVES IN CORE. Two failures on forgejo.kensand.net, both measured
 * 2026-12-06, had the same shape: the tool answered something that READS as
 * success while the caller's payload never went out.
 *
 *   1. `f fj call repoCreatePullReviewRequests ... body:{reviewers:["paw"]}`
 *      answered 201 with `[]` and attached nobody. The PR sat with no reviewer
 *      while the tool reported the attach — indistinguishable from "paw is
 *      slow", and paw's absence was diagnosed as capacity, for an hour.
 *   2. `f fj POST .../pulls/1751/merge` answered `API error [Do]: Required` —
 *      which is the endpoint's real answer to an EMPTY body. The
 *      {"Do":"merge"} in the caller's hand never went out. A dropped required
 *      body is indistinguishable from a gate refusal.
 *
 * The class fix, not two special cases: the caller's body is data, and this
 * module's ONE job is to put it on the wire VERBATIM. The permitted
 * transformations are exactly two, both explicit in the options object:
 *
 *   - fill `{template}` slots in `url` from `path` (and fail loudly on an
 *     unfilled slot — a literal "{owner}" in a URL is a confusing server-side
 *     lookup, not a 404 we can explain);
 *   - the documented top-level `body` key IS the request body (the SDK's
 *     option shape), and may arrive as a JSON string, which is parsed once —
 *     a quoted `'{...}'` on a command line is the caller's intent to send the
 *     object, not a string body.
 *
 * What this module refuses to do is GUESS. A previous revision rebuilt bodies
 * out of loose keys with case-folded names; that is how a capitalized
 * top-level field (`Do`) vanished — the guesser keyed on lowercase `do`,
 * matched nothing, and sent nothing. A body that arrived is passed through
 * key for key, case for case, array for array. And a request the caller never
 * gave a body to carries no body: we never dress a payload-less POST in `{}`
 * to look complete.
 *
 * Core stays minimal: `node:` builtins only, and nothing here imports a uck.
 */

/** The subset of fetch's response shape this module needs. */
export interface FjResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export interface FjSendOptions {
  /** Path from the host root, may carry {template} slots. */
  url: string;
  method?: string;
  /** Template fills, keyed by slot name. Never part of the body. */
  path?: Record<string, unknown>;
  /** Query params. Never part of the body. */
  query?: Record<string, unknown>;
  /** The caller's request body. Sent VERBATIM (after at most one documented JSON parse). */
  body?: unknown;
}

export interface FjSendExtra {
  /** Host root, e.g. https://forgejo.kensand.net/api/v1 */
  base?: string;
  headers?: Record<string, string>;
  fetchImpl?: (url: string, init?: unknown) => Promise<FjResponse>;
}

/**
 * Fill {slots} in a path template. Throws on an unfilled slot: a literal
 * "{owner}" on the wire produces a server-side lookup with a nonsense name,
 * which every reader misdiagnoses.
 */
export function fillTemplate(url: string, pathParams: Record<string, unknown> = {}): string {
  const missing: string[] = [];
  const filled = url.replace(/\{([^{}/]+?)(?:\*)?\}/g, (_m, slot: string) => {
    const v = pathParams[slot];
    if (v === undefined) {
      missing.push(slot);
      return `{${slot}}`;
    }
    return encodeURIComponent(String(v));
  });
  if (missing.length) {
    throw new Error(`missing path parameter(s): ${[...new Set(missing)].join(", ")} for ${url}`);
  }
  return filled;
}

/**
 * normalizeBody — the ONE body transformation, and it is the documented one.
 *
 * The caller's body IS the wire body. Key for key, case for case, array for
 * array, nesting for nesting — `{body: "hello"}` goes out as `{"body":
 * "hello"}` (Forgejo's comment shape), `{body: {event: ...}}` as-is (the
 * review shape), `{Do: "merge"}` capitalized, `{reviewers: ["paw"]}` as an
 * object holding an array. There is NO unwrapping step: an earlier design
 * unwrapped a one-key `{body: X}` payload to X, which broke the comment shape
 * that legitimately carries exactly that body (`{"body":"..."}` -> sent
 * `"..."` -> `[Body]: Required` again, with a new name). A wrapper that
 * "understands" payloads is a wrapper that drops them.
 *
 * The one textual transformation: a body that arrived as a non-empty JSON
 * STRING is parsed once, because a quoted '{...}' from a command line is the
 * caller's intent to send the parsed object, not a string. A string that is
 * not JSON stays a string body.
 *
 * `undefined` stays `undefined`: a caller who passed no body sends no body.
 */
export function normalizeBody(body: unknown): unknown {
  let b = body;
  if (typeof b === "string") {
    if (!b.trim()) return b;
    try { b = JSON.parse(b); } catch { return b; /* a real string body */ }
  }
  return b;
}

/**
 * sendEndpoint — put the caller's option object on the wire.
 *
 * The outgoing request body deep-equals the caller's (normalized) body for
 * every shape: a capitalized top-level field, a nested body, a flat body, an
 * array body. If a body was given and cannot be serialized, that is a hard
 * failure — an empty request presented as a completed call is the exact lie
 * this module exists to stop.
 */
export async function sendEndpoint(opts: FjSendOptions, extra: FjSendExtra = {}): Promise<FjResponse> {
  const base = (extra.base || "").replace(/\/+$/, "");
  if (!base) throw new Error("fj-http: no base url");
  const doFetch = extra.fetchImpl || ((u: string, init?: unknown) => fetch(u, init as never) as unknown as Promise<FjResponse>);

  const url = base + fillTemplate(opts.url, opts.path || {}) + qs(opts.query);
  const method = (opts.method || "GET").toUpperCase();

  let payload: string | undefined;
  const body = normalizeBody(opts.body);
  if (body !== undefined) {
    try {
      payload = typeof body === "string" ? body : JSON.stringify(body);
    } catch (e) {
      throw new Error(`fj-http: request body cannot be serialized (${(e as Error).message}); refusing to send a body-less request`);
    }
  }

  return doFetch(url, {
    method,
    headers: { ...(payload !== undefined ? { "Content-Type": "application/json" } : {}), ...(extra.headers || {}) },
    ...(payload !== undefined ? { body: payload } : {}),
  });
}

function qs(query?: Record<string, unknown>): string {
  if (!query) return "";
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
}

// live-verify-quoting.mjs — the quoting-wrapper defect, live, on the SAFE surface
// (maw-ops issue 38's comment endpoint — an issue comment, not a PR: no merge and
// no review event is reachable here). Prints the exact bytes it puts on the wire.
// The probe comment is deleted afterwards.
import { readFileSync } from "node:fs";
import { sendEndpoint } from "./dist/fj-http.js";

const token = readFileSync("/root/.forgejo-token", "utf8").trim();
const base = "https://forgejo.kensand.net/api/v1";
const headers = { Authorization: `token ${token}` };

const proxyFetch = async (url, init = {}) => {
  console.log("WIRE >>>", init.method, url);
  console.log("WIRE >>> body:", init.body === undefined ? "(none)" : init.body);
  const res = await fetch(url, init);
  console.log("WIRE <<<", res.status);
  return res;
};

// Leg A — the module, with the quoted JSON-string body exactly as a shell hands it.
const a = await sendEndpoint(
  {
    url: "/repos/kensand.net/maw-ops/issues/38/comments",
    method: "POST",
    body: '{"body":"live-verify (fcli fj-http card, session c9988f88): module leg, quoted JSON body — safe to delete"}',
  },
  { base, headers, fetchImpl: proxyFetch },
);
const aData = await a.json().catch(() => null);
console.log("MODULE leg: status", a.status, "id", aData?.id ?? JSON.stringify(aData));

// Leg B — raw fetch, same bytes, for comparison.
const raw = await fetch(base + "/repos/kensand.net/maw-ops/issues/38/comments", {
  method: "POST",
  headers: { ...headers, "Content-Type": "application/json" },
  body: '{"body":"live-verify (fcli card): raw fetch leg — safe to delete"}',
});
const bData = await raw.json().catch(() => null);
console.log("RAW    leg: status", raw.status, "id", bData?.id ?? JSON.stringify(bData));

// Clean up both probe comments (DELETE of OUR OWN comments only).
for (const id of [aData?.id, bData?.id].filter(Boolean)) {
  const d = await fetch(`${base}/repos/kensand.net/maw-ops/issues/comments/${id}`, {
    method: "DELETE",
    headers,
  });
  console.log("cleanup DELETE", id, "->", d.status);
}

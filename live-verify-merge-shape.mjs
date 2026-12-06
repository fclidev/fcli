// live-verify-merge-shape.mjs — the merge-body leg, LIVE, at a PR that cannot
// merge as anything but a refusal: POST /pulls/45/merge on kensand.net/maw-ops
// from a worker row that has no merge rights. Expected: the gate's own 405 words
// for BOTH legs — proof the body reached the wire (an empty body answers
// "[Do]: Required" instead, which is what the broken wrapper produced).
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

const r = await sendEndpoint(
  { url: "/repos/kensand.net/maw-ops/pulls/45/merge", method: "POST", body: { Do: "merge" } },
  { base, headers, fetchImpl: proxyFetch },
);
console.log("MODULE leg: status", r.status, "body:", (await r.text()).trim());

const raw = await fetch(base + "/repos/kensand.net/maw-ops/pulls/45/merge", {
  method: "POST",
  headers: { ...headers, "Content-Type": "application/json" },
  body: JSON.stringify({ Do: "merge" }),
});
console.log("RAW    leg: status", raw.status, "body:", (await raw.text()).trim());

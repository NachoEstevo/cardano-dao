// Same-origin access to public Preprod only. Forward the payload, never credentials.
const reads = new Set(["tip", "genesis", "epoch_params", "asset_history", "policy_asset_mints"]);
const posts = new Set(["address_utxos", "address_info", "block_info", "utxo_info", "tx_info", "tx_cbor", "tx_status", "ogmios", "submittx"]);
const history = new Set(["asset_history", "policy_asset_mints", "tx_info", "tx_cbor"]);
const MAX_BYTES = 262144;

export default {
  async fetch(request) {
    const route = new URL(request.url);
    const resource = route.searchParams.get("resource") ?? route.pathname.split("/").pop();
    const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    const empty = status => new Response(null, { status, headers });
    if (history.has(resource)) {
      headers.set("Access-Control-Allow-Origin", "*");
      headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      headers.set("Access-Control-Allow-Headers", "Content-Type");
      if (request.method === "OPTIONS") return empty(204);
    }
    const post = request.method === "POST" && posts.has(resource);
    if (!post && !(request.method === "GET" && reads.has(resource))) return empty(404);
    const target = new URL("https://preprod.koios.rest/api/v1/" + resource);
    if (resource === "asset_history") {
      const policy = route.searchParams.get("_asset_policy");
      const name = route.searchParams.get("_asset_name");
      if (!/^[0-9a-f]{56}$/.test(policy) || !/^[0-9a-f]{64}$/.test(name)) return empty(400);
      target.searchParams.set("_asset_policy", policy);
      target.searchParams.set("_asset_name", name);
    }
    if (resource === "policy_asset_mints") {
      const policy = route.searchParams.get("_asset_policy");
      const offset = route.searchParams.get("offset");
      if (!/^[0-9a-f]{56}$/.test(policy) || !/^\d{1,5}$/.test(offset) ||
          route.searchParams.get("limit") !== "7" || route.searchParams.get("order") !== "creation_time.desc,asset_name.asc") {
        return empty(400);
      }
      target.searchParams.set("_asset_policy", policy);
      target.searchParams.set("order", "creation_time.desc,asset_name.asc");
      target.searchParams.set("limit", "7");
      target.searchParams.set("offset", offset);
    }
    const epoch = route.searchParams.get("_epoch_no");
    if (resource === "epoch_params" && epoch !== null) {
      if (!/^\d{1,8}$/.test(epoch)) return empty(400);
      target.searchParams.set("_epoch_no", epoch);
    }
    const upstreamHeaders = { Accept: "application/json" };
    let body;
    if (post) {
      const type = resource === "submittx" ? "application/cbor" : "application/json";
      if (request.headers.get("content-type")?.split(";")[0] !== type) return empty(415);
      if (Number(request.headers.get("content-length")) > MAX_BYTES) return empty(413);
      body = await request.arrayBuffer();
      if (body.byteLength > MAX_BYTES) return empty(413);
      if (!body.byteLength) return empty(400);
      upstreamHeaders["Content-Type"] = type;
    }
    try {
      const result = await fetch(target, { method: request.method, headers: upstreamHeaders, body, signal: AbortSignal.timeout(15000) });
      headers.set("Content-Type", result.headers.get("content-type") ?? "application/json");
      return new Response(result.body, { status: result.status, headers });
    } catch {
      return new Response("Preprod indexer unavailable.", { status: 502, headers });
    }
  },
};

// Same-origin access to public Preprod only. Never forward cookies or credentials.
const get = new Set(["tip", "genesis", "epoch_params", "asset_history"]);
const post = new Set(["address_utxos", "address_info", "utxo_info", "tx_info", "tx_cbor", "tx_status", "ogmios", "submittx"]);
export default async function handler(req, res) {
  const { resource, _asset_policy: policy, _asset_name: name, _epoch_no: epoch } = req.query;
  const method = req.method;
  if (["asset_history", "tx_info", "tx_cbor"].includes(resource)) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (method === "OPTIONS") return res.status(204).end();
  }
  if (!(method === "GET" && get.has(resource) || method === "POST" && post.has(resource))) {
    return res.status(404).end();
  }
  const upstream = new URL("https://preprod.koios.rest/api/v1/" + resource);
  if (resource === "asset_history") {
    if (!/^[0-9a-f]{56}$/.test(policy) || !/^[0-9a-f]{64}$/.test(name)) return res.status(400).end();
    upstream.searchParams.set("_asset_policy", policy);
    upstream.searchParams.set("_asset_name", name);
  }
  if (resource === "epoch_params" && epoch !== undefined) {
    if (!/^\d{1,8}$/.test(epoch)) return res.status(400).end();
    upstream.searchParams.set("_epoch_no", epoch);
  }
  const headers = { Accept: "application/json" };
  let body;
  if (method === "POST") {
    const binary = resource === "submittx";
    headers["Content-Type"] = binary ? "application/cbor" : "application/json";
    if (binary && !Buffer.isBuffer(req.body)) return res.status(415).end();
    body = binary ? req.body : typeof req.body === "string" ? req.body : JSON.stringify(req.body);
    if (!body || Buffer.byteLength(body) > 262144) return res.status(413).end();
  }
  try {
    const result = await fetch(upstream, { method, headers, body, signal: AbortSignal.timeout(15000) });
    res.setHeader("Content-Type", result.headers.get("content-type") ?? "application/json");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    return res.status(result.status).send(Buffer.from(await result.arrayBuffer()));
  } catch {
    return res.status(502).json({ error: "Preprod indexer unavailable." });
  }
}

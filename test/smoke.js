// Runtime smoke test (NODE-13): runs the built SDK against a fake fetch. Shared by
// runtime-smoke.mjs (Node, Bun, Deno) and isolate-smoke.mjs (workerd, edge-runtime).
export async function smoke(sdk) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", body: init.body });
    if (String(url).endsWith("/v1/sdk-config")) return new Response("{}", { status: 404 });
    const n = init.body ? (JSON.parse(init.body).items?.length ?? 0) : 0;
    return new Response(JSON.stringify({ upserted: n }), { status: 200 });
  };
  const bv = new sdk.Bivrotha({ baseUrl: "https://edge.test", apiKey: "k", flushAt: 1, fetch });
  const c = bv.withConsent(["analytics"]);
  if (!(await c.track("smoke_run", { ok: true }, { anonymousId: "a1" }))) {
    throw new Error("track refused a consented event");
  }
  await bv.flush();
  const sent = calls.find((x) => x.url === "https://edge.test/v1/events" && x.method === "POST");
  if (!sent || JSON.parse(sent.body).eventName !== "smoke_run") {
    throw new Error(`event not sent: ${JSON.stringify(calls.map((x) => x.url))}`);
  }
  const up = await bv.catalog.upsert([{ id: "i1" }]);
  if (up.upserted !== 1) throw new Error("catalog upsert failed");
  const t = Math.floor(Date.now() / 1000);
  const sig = await sdk.signWebhook("s", "{}", t);
  if (!(await sdk.verifyWebhook("s", "{}", sig))) throw new Error("webhook signature mismatch");
  await bv.shutdown();
  return "ok";
}

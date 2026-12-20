import { expect, it, vi } from "vitest";
import { Admin, BatchNotAtomicError } from "./admin.js";

const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

it("sends the bearer token and org, and maps routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok([]));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app/" });
  await a.properties.list();
  await a.flags.put("p1", {
    key: "f",
    enabled: true,
    default_variant: "c",
    variants: [{ key: "c", weight: 1 }],
  });
  await a.keys.rotate("k/1");
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/properties?orgId=o1");
  expect((f.mock.calls[0]?.[1]?.headers as Record<string, string>)?.authorization).toBe("Bearer t");
  expect(String(f.mock.calls[1]?.[0])).toBe("https://app/api/v1/flags?orgId=o1&propertyId=p1");
  expect(f.mock.calls[1]?.[1]?.method).toBe("PUT");
  expect(String(f.mock.calls[2]?.[0])).toBe("https://app/api/v1/keys/k%2F1/rotate?orgId=o1");
});

it("sends apiVersion as the API-Version header (DX-85), and nothing without it", async () => {
  const f = vi.fn<typeof fetch>(async () => ok([]));
  await new Admin({ token: "t", orgId: "o1", fetch: f, apiVersion: "2026-12-19" }).orgs.list();
  await new Admin({ token: "t", orgId: "o1", fetch: f }).orgs.list();
  const h = (i: number) => f.mock.calls[i]?.[1]?.headers as Record<string, string>;
  expect(h(0)["api-version"]).toBe("2026-12-19");
  expect(h(1)["api-version"]).toBeUndefined();
});

it("catalog upsert chunks at 1000", async () => {
  const f = vi.fn<typeof fetch>(async (_u, init) =>
    ok({ upserted: JSON.parse(String(init?.body)).items.length }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f });
  const items = Array.from({ length: 2500 }, (_, i) => ({
    id: `i${i}`,
    slot: "shop",
    taxonomy: {},
  }));
  expect(await a.catalog.upsert(items)).toEqual({ upserted: 2500 });
  expect(f).toHaveBeenCalledTimes(3);
});

it("throws typed errors", async () => {
  const f = vi.fn<typeof fetch>(
    async () => new Response('{"error":"forbidden","message":"no"}', { status: 403 }),
  );
  await expect(new Admin({ token: "t", fetch: f }).orgs.list()).rejects.toMatchObject({
    status: 403,
    code: "forbidden",
  });
});

it("reads and sets the org's notice contacts and lists its notices", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.orgs.update({ contacts: { security: ["sec@example.com"] } });
  await a.orgs.confirmContacts();
  await a.notices.list({ kind: "security", limit: 5 });
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/orgs/o1?orgId=o1");
  expect(f.mock.calls[0]?.[1]?.method).toBe("PATCH");
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
    contacts: { security: ["sec@example.com"] },
  });
  expect(String(f.mock.calls[1]?.[0])).toBe("https://app/api/v1/orgs/o1/contacts/confirm?orgId=o1");
  expect(String(f.mock.calls[2]?.[0])).toBe(
    "https://app/api/v1/notices?orgId=o1&kind=security&limit=5",
  );
});

it("key hygiene, public-key rotation and audit routes", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.keys.rotate("k1", { overlapHours: 2 });
  await a.keys.update("k1", { allowedIps: ["203.0.113.0/24"] });
  await a.keys.rotatePublic("p1", { overlapHours: 0 });
  await a.audit.list({ action: "key.", limit: 10 });
  expect(String(f.mock.calls[0]?.[0])).toBe(
    "https://app/api/v1/keys/k1/rotate?orgId=o1&overlapHours=2",
  );
  expect(f.mock.calls[1]?.[1]?.method).toBe("PATCH");
  expect(String(f.mock.calls[2]?.[0])).toBe(
    "https://app/api/v1/properties/p1/public-key/rotate?orgId=o1&overlapHours=0",
  );
  expect(String(f.mock.calls[3]?.[0])).toBe(
    "https://app/api/v1/audit?orgId=o1&action=key.&limit=10",
  );
});

it("audit reads of the data log, the action reference and replay by seq", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.audit.list({ log: "data", subject: "email:a@b.co", actorType: "key", tokenId: "k1" });
  await a.audit.actions({ log: "admin" });
  await a.webhooks.replay("w1", { afterSeq: 41, limit: 500 });
  expect(String(f.mock.calls[0]?.[0])).toBe(
    "https://app/api/v1/audit?orgId=o1&log=data&subject=email%3Aa%40b.co&actorType=key&tokenId=k1",
  );
  expect(String(f.mock.calls[1]?.[0])).toBe("https://app/api/v1/audit/actions?orgId=o1&log=admin");
  expect(String(f.mock.calls[2]?.[0])).toBe("https://app/api/v1/webhooks/w1/replay?orgId=o1");
  expect(f.mock.calls[2]?.[1]?.method).toBe("POST");
  expect(JSON.parse(String(f.mock.calls[2]?.[1]?.body))).toEqual({ afterSeq: 41, limit: 500 });
});

it("staff access: the org setting and the owner's decisions", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.orgs.update({ supportAccess: "never" });
  await a.operatorAccess.list({ "filter[status]": "pending", limit: 5 });
  await a.operatorAccess.approve("g1");
  await a.operatorAccess.deny("g2");
  await a.operatorAccess.revoke("g3");
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/orgs/o1?orgId=o1");
  expect(f.mock.calls[0]?.[1]?.method).toBe("PATCH");
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({ supportAccess: "never" });
  expect(String(f.mock.calls[1]?.[0])).toBe(
    "https://app/api/v1/operator-access?orgId=o1&filter%5Bstatus%5D=pending&limit=5",
  );
  expect(f.mock.calls.slice(2).map((c) => [c[1]?.method, String(c[0])])).toEqual([
    ["POST", "https://app/api/v1/operator-access/g1/approve?orgId=o1"],
    ["POST", "https://app/api/v1/operator-access/g2/deny?orgId=o1"],
    ["POST", "https://app/api/v1/operator-access/g3/revoke?orgId=o1"],
  ]);
});

it("uses the resource routes for schemas, properties and the flag kill switch", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.schemas.get("order placed", 2);
  await a.schemas.delete("signup");
  await a.properties.get("p1");
  await a.flags.kill("p1", "checkout", "bad deploy");
  const urls = f.mock.calls.map((c) => String(c[0]));
  expect(urls).toEqual([
    "https://app/api/v1/schemas/order%20placed?orgId=o1&version=2",
    "https://app/api/v1/schemas/signup?orgId=o1",
    "https://app/api/v1/properties/p1?orgId=o1",
    "https://app/api/v1/flags/kill?orgId=o1&propertyId=p1&key=checkout",
  ]);
  expect(f.mock.calls[1]?.[1]?.method).toBe("DELETE");
  expect(JSON.parse(String(f.mock.calls[3]?.[1]?.body))).toEqual({ reason: "bad deploy" });
});

it("covers sources, destinations, journeys, predictions, connectors and sdk-config", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.sources.patch("s/1", { name: "web" });
  await a.destinations.test("d1");
  await a.journeys.setStatus("j1", "paused");
  await a.predictions.delete("churn");
  await a.connectors.delete("crm", "k 1");
  await a.transformations.activate("t1", 3);
  await a.consentSettings.put({ regions: [] });
  await a.sdkConfig.put("p1", { killSwitch: false }, { confirmProd: true });
  const calls = f.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`);
  expect(calls).toEqual([
    "PATCH https://app/api/v1/sources/s%2F1?orgId=o1",
    "POST https://app/api/v1/destinations/d1/test?orgId=o1",
    "POST https://app/api/v1/journeys/j1/status?orgId=o1",
    "DELETE https://app/api/v1/predictions/churn?orgId=o1",
    "DELETE https://app/api/v1/connectors/crm/k%201?orgId=o1",
    "POST https://app/api/v1/transformations/t1/versions/3/activate?orgId=o1",
    "PUT https://app/api/v1/consent/settings?orgId=o1",
    "PUT https://app/api/v1/sdk-config?orgId=o1&propertyId=p1",
  ]);
  const h = f.mock.calls[7]?.[1]?.headers as Record<string, string>;
  expect(h["x-confirm-environment"]).toBe("prod");
});

it("exposes billing: plan and usage, invoices, plan change", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.billing.get();
  await a.billing.invoices();
  await a.billing.changePlan("growth");
  const calls = f.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`);
  expect(calls).toEqual([
    "GET https://app/api/v1/billing?orgId=o1",
    "GET https://app/api/v1/billing/invoices?orgId=o1",
    "POST https://app/api/v1/billing?orgId=o1",
  ]);
  expect(JSON.parse(String(f.mock.calls[2]?.[1]?.body))).toEqual({ plan: "growth" });
});

it("reads the SLA month, claims its credit and reads the prober's windows", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.billing.sla({ period: "2027-01" });
  await a.billing.sla();
  await a.billing.claimSla("2027-01");
  await a.status.probes({ component: "lookup", bucket: "1h" });
  await a.status.sloHistory("lookup_availability", 6);
  expect(f.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`)).toEqual([
    "GET https://app/api/v1/billing/sla?orgId=o1&period=2027-01",
    "GET https://app/api/v1/billing/sla?orgId=o1",
    "POST https://app/api/v1/billing/sla/claims?orgId=o1",
    "GET https://app/api/v1/status/probes?orgId=o1&component=lookup&bucket=1h",
    "GET https://app/api/v1/status/slos/lookup_availability/history?orgId=o1&months=6",
  ]);
  expect(JSON.parse(String(f.mock.calls[2]?.[1]?.body))).toEqual({ period: "2027-01" });
});

it("reads and sets the profile change thresholds", async () => {
  const f = vi.fn<typeof fetch>(async () =>
    ok({ interestThreshold: 0.5, scoreDelta: 0.05, updatedAt: "2026-12-19T10:00:00.000Z" }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.profileChangeSettings.get();
  const set = await a.profileChangeSettings.set({ scoreDelta: 0.05 });
  expect(f.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`)).toEqual([
    "GET https://app/api/v1/profiles/change-settings?orgId=o1",
    "PUT https://app/api/v1/profiles/change-settings?orgId=o1",
  ]);
  expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({ scoreDelta: 0.05 });
  expect(set.scoreDelta).toBe(0.05);
});

it("reads and lifts a tombstone by subject, sending the reason as the body", async () => {
  const f = vi.fn<typeof fetch>(async () =>
    ok({ subject: "u 1", tombstoned: true, active: false }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.getTombstone("u 1");
  const lifted = await a.liftTombstone("u 1", { reason: "signed up again" });
  expect(f.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`)).toEqual([
    "GET https://app/api/v1/consent/tombstones?orgId=o1&subject=u+1",
    "DELETE https://app/api/v1/consent/tombstones?orgId=o1&subject=u+1",
  ]);
  expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({ reason: "signed up again" });
  expect(lifted.active).toBe(false);
});

it("dryRun: true asks for the would-be result and types it", async () => {
  const dry = {
    dryRun: true,
    status: 200,
    resource: { key: "f" },
    diff: [{ path: "rolloutPct", before: 10, after: 50 }],
    requires: {
      permission: "property.manage",
      feature: null,
      requiredPlan: null,
      planOk: true,
      approval: null,
      confirmEnvironment: "prod",
    },
    events: ["flag.save"],
  };
  const f = vi.fn<typeof fetch>(async () => ok(dry));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  const r = await a.request<{ key: string }>("PATCH", "/flags/f", {
    query: { propertyId: "p1" },
    body: { rolloutPct: 50 },
    dryRun: true,
  });
  expect(String(f.mock.calls[0]?.[0])).toBe(
    "https://app/api/v1/flags/f?orgId=o1&propertyId=p1&dryRun=1",
  );
  expect(r.diff?.[0]).toEqual({ path: "rolloutPct", before: 10, after: 50 });
  expect(r.requires.confirmEnvironment).toBe("prod");
  expect(r.resource?.key).toBe("f");
  await a.request("GET", "/flags/f");
  expect(String(f.mock.calls[1]?.[0])).not.toContain("dryRun");
});

it("deprecations.list asks GET /deprecations for the window (DX-54)", async () => {
  const body = { windowDays: 7, items: [], sdkVersions: [], clean: true };
  const f = vi.fn<typeof fetch>(async () => ok(body));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app/" });
  expect(await a.deprecations.list({ days: 7 })).toEqual(body);
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/deprecations?orgId=o1&days=7");
});

it("aspect map version and change feed", async () => {
  const f = vi.fn<typeof fetch>(async (u) =>
    String(u).includes("/aspects/changes")
      ? ok({ version: 4, since: 2, items: [{ key: "a.x" }], nextCursor: null })
      : ok({ version: 4, items: [], total: 0, nextCursor: null }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  expect(await a.aspects.version()).toBe(4);
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/aspects?orgId=o1&limit=1");
  await a.aspects.changes({ since: 2, change: "merged", affected: true, limit: 5 });
  const q = new URL(String(f.mock.calls[1]?.[0])).searchParams;
  expect([q.get("since"), q.get("change"), q.get("affected"), q.get("limit")]).toEqual([
    "2",
    "merged",
    "true",
    "5",
  ]);
  const seen: unknown[] = [];
  for await (const c of a.aspects.allChanges({ since: 2 })) seen.push(c);
  expect(seen).toEqual([{ key: "a.x" }]);
});

it("aspects.get sends depth, types and minWeight; aspects.types reads the closed list (PF-42, PF-43)", async () => {
  const f = vi.fn<typeof fetch>(async (u) =>
    ok(String(u).includes("/aspects/types") ? { items: [{ type: "ratio" }] } : { key: "a.x" }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.aspects.get("a.x", 2);
  expect(new URL(String(f.mock.calls[0]?.[0])).searchParams.get("depth")).toBe("2");
  await a.aspects.get("a.x", { depth: 1, types: ["implies", "correlates_with"], minWeight: 0.4 });
  const q = new URL(String(f.mock.calls[1]?.[0])).searchParams;
  expect([q.get("depth"), q.get("types"), q.get("minWeight")]).toEqual([
    "1",
    "implies,correlates_with",
    "0.4",
  ]);
  expect((await a.aspects.types()).items[0]?.type).toBe("ratio");
  expect(String(f.mock.calls[2]?.[0])).toBe("https://app/api/v1/aspects/types?orgId=o1");
});

it("aspects.search asks GET /aspects/search with q, domains and limit (PF-51)", async () => {
  const hit = {
    key: "resale_secondhand.flipping_activity",
    score: 0.71,
    reason: { fields: ["label"], terms: ["reseller"], text: "label matches 'reseller'" },
  };
  const f = vi.fn<typeof fetch>(async () =>
    ok({ query: { text: "reseller", terms: ["reseller"] }, items: [hit] }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  const r = await a.aspects.search("reseller", {
    domain: ["marketplace_seller", "resale_secondhand"],
    limit: 5,
  });
  expect(r.items[0]?.score).toBe(0.71);
  const u = new URL(String(f.mock.calls[0]?.[0]));
  expect(u.pathname).toBe("/api/v1/aspects/search");
  expect([...u.searchParams.entries()]).toEqual(
    expect.arrayContaining([
      ["q", "reseller"],
      ["domain", "marketplace_seller,resale_secondhand"],
      ["limit", "5"],
    ]),
  );
});

it("aspects.list sends the named filters, fields and relations (PF-55, PF-Q13)", async () => {
  const f = vi.fn<typeof fetch>(async () =>
    ok({ version: 4, items: [], total: 0, nextCursor: null }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.aspects.list({
    purposes: "advertising",
    sources: ["declared"],
    type: ["enum", "multi_enum"],
    overridden: true,
    explicitConsent: false,
    fields: ["key", "type"],
    relations: true,
    sort: "-label",
    limit: 5,
  });
  const q = new URL(String(f.mock.calls[0]?.[0])).searchParams;
  expect(Object.fromEntries(q)).toMatchObject({
    purposes: "advertising",
    sources: "declared",
    type: "enum,multi_enum",
    overridden: "true",
    explicitConsent: "false",
    fields: "key,type",
    relations: "true",
    sort: "-label",
    limit: "5",
  });
});

it("aspects.sizeConversions sends the domain and scale (PF-59)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ version: 1, rows: [] }));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.aspects.sizeConversions({ domain: "footwear", scale: "mens" });
  const u = new URL(String(f.mock.calls[0]?.[0]));
  expect(u.pathname).toBe("/api/v1/aspects/size-conversions");
  expect([u.searchParams.get("domain"), u.searchParams.get("scale")]).toEqual(["footwear", "mens"]);
  await a.aspects.sizeConversions({ domain: "vintage_offsets" });
  expect(new URL(String(f.mock.calls[1]?.[0])).searchParams.has("scale")).toBe(false);
});

it("preferences.setBatch PUTs the rows with Date times as ISO strings (PF-77)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ results: [], written: 1, failed: 0, ok: true }));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  const r = await a.preferences.setBatch(
    [{ subject: "account:1", values: { size: ["M"] }, setAt: new Date("2025-03-01T10:00:00Z") }],
    { property: "p1" },
  );
  expect(r.ok).toBe(true);
  expect(String(f.mock.calls[0]?.[0])).toBe(
    "https://app/api/v1/profiles/preferences/batch?orgId=o1&property=p1",
  );
  expect(f.mock.calls[0]?.[1]?.method).toBe("PUT");
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
    rows: [{ subject: "account:1", values: { size: ["M"] }, setAt: "2025-03-01T10:00:00.000Z" }],
  });
});

it("reads the sensitive-term list, checks a payload and saves item fields", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.sensitiveTerms({ version: 2 });
  await a.checkSensitivity({ attributes: { title: "Kids bike" }, eventName: "view", locale: "de" });
  await a.schemaSettings.put({ eventName: "*", subjectMatter: { title: "item" } });
  expect(f.mock.calls.map(([u, i]) => `${i?.method ?? "GET"} ${String(u)}`)).toEqual([
    "GET https://app/api/v1/consent/sensitive-terms?orgId=o1&version=2",
    "POST https://app/api/v1/events/sensitivity-check?orgId=o1",
    "PUT https://app/api/v1/schemas/settings?orgId=o1",
  ]);
  expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({
    attributes: { title: "Kids bike" },
    eventName: "view",
    locale: "de",
  });
  expect(JSON.parse(String(f.mock.calls[2]?.[1]?.body)).subjectMatter).toEqual({ title: "item" });
});

it("reads, writes and deletes the complement map of a catalog (RC-63)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.catalogs.complements.get({ catalog: "shop" });
  await a.catalogs.complements.put({
    catalog: "shop",
    map: { Tops: ["Bottoms"], Hats: null },
    mode: "merge",
  });
  await a.catalogs.complements.delete({ catalog: "shop", category: "Tops" });
  expect(f.mock.calls.map(([u, i]) => `${i?.method ?? "GET"} ${String(u)}`)).toEqual([
    "GET https://app/api/v1/catalogs/complements?orgId=o1&catalog=shop",
    "PUT https://app/api/v1/catalogs/complements?orgId=o1",
    "DELETE https://app/api/v1/catalogs/complements?orgId=o1&catalog=shop&category=Tops",
  ]);
  expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({
    catalog: "shop",
    map: { Tops: ["Bottoms"], Hats: null },
    mode: "merge",
  });
});

it("reads the descriptor-field rule: terms, batch check, catalog counts and health (MK-51)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.eventSensitiveTerms({ version: 3 });
  await a.checkSensitivityBatch({ items: [{ id: "i1", title: "Kids rain jacket" }], texts: ["x"] });
  await a.catalogSensitivity({ catalog: "shop" });
  await a.rescanCatalogSensitivity({ catalog: "shop" });
  await a.sensitivityHealth({ days: 7, propertyId: "p1" });
  expect(f.mock.calls.map(([u, i]) => `${i?.method ?? "GET"} ${String(u)}`)).toEqual([
    "GET https://app/api/v1/events/sensitive-terms?orgId=o1&version=3",
    "POST https://app/api/v1/events/sensitivity-check?orgId=o1",
    "GET https://app/api/v1/catalogs/sensitivity?orgId=o1&catalog=shop",
    "POST https://app/api/v1/catalogs/sensitivity?orgId=o1",
    "GET https://app/api/v1/data-health/sensitivity?orgId=o1&days=7&propertyId=p1",
  ]);
  expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({
    items: [{ id: "i1", title: "Kids rain jacket" }],
    texts: ["x"],
  });
  expect(JSON.parse(String(f.mock.calls[3]?.[1]?.body))).toEqual({ catalog: "shop" });
});

it("proposes taxonomy nodes and maps values (PF-29)", async () => {
  const f = vi.fn<typeof fetch>(async () =>
    ok({ items: [], reviewTargetDays: 5, nextCursor: null }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.taxonomy.propose([{ parent: "commerce", label: "Vinyl" }]);
  await a.taxonomy.proposals({ state: "pending", limit: 20 });
  await a.mappings.put({
    eventName: "listing_viewed",
    sourcePath: "/category",
    taxonomyNodeId: "commerce.fashion.footwear",
    match: { oneOf: ["boots", "clogs"] },
  });
  await a.mappings.bulk({
    eventName: "listing_viewed",
    sourcePath: "/category",
    rules: [{ match: { prefix: "sneak" }, taxonomyNodeId: "commerce.fashion.footwear" }],
  });
  await a.mappings.coverage({ event: "listing_viewed", limit: 50, values: true });
  const call = (i: number) => [String(f.mock.calls[i]?.[0]), f.mock.calls[i]?.[1]?.method] as const;
  expect(call(0)).toEqual(["https://app/api/v1/taxonomy/proposals?orgId=o1", "POST"]);
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
    nodes: [{ parent: "commerce", label: "Vinyl" }],
  });
  expect(call(1)[0]).toBe("https://app/api/v1/taxonomy/proposals?orgId=o1&state=pending&limit=20");
  expect(call(2)).toEqual(["https://app/api/v1/mappings?orgId=o1", "PUT"]);
  expect(JSON.parse(String(f.mock.calls[2]?.[1]?.body)).match).toEqual({
    oneOf: ["boots", "clogs"],
  });
  expect(call(3)).toEqual(["https://app/api/v1/mappings/bulk?orgId=o1", "PUT"]);
  expect(call(4)[0]).toBe(
    "https://app/api/v1/mappings/coverage?orgId=o1&event=listing_viewed&limit=50&values=true",
  );
});

it("suggests and applies mapping nodes, reads one proposal and sets networkSample (IN-89, IN-92)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ items: [], added: [], mapping: null }));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.mappings.suggestions({ event: "product_view", sourcePath: "/category", minScore: 0.4 });
  await a.mappings.applySuggestions({ eventName: "product_view", sourcePath: "/category" });
  await a.taxonomy.proposal("commerce.fashion.footwear.clogs");
  await a.properties.update("p1", { networkSample: true });
  const call = (i: number) => [String(f.mock.calls[i]?.[0]), f.mock.calls[i]?.[1]?.method] as const;
  expect(call(0)).toEqual([
    "https://app/api/v1/mappings/suggestions?orgId=o1&event=product_view&sourcePath=%2Fcategory&minScore=0.4",
    "GET",
  ]);
  expect(call(1)).toEqual(["https://app/api/v1/mappings/suggestions/apply?orgId=o1", "POST"]);
  expect(call(2)[0]).toBe(
    "https://app/api/v1/taxonomy/proposals/commerce.fashion.footwear.clogs?orgId=o1",
  );
  expect(JSON.parse(String(f.mock.calls[3]?.[1]?.body))).toEqual({ networkSample: true });
});

it("batch sends atomic and dryRun in the body and the batch's own Idempotency-Key as a header (DX-88)", async () => {
  const answer = {
    results: [{ id: "a", status: 200, body: {}, rolledBack: true }],
    ok: false,
    atomic: true,
    committed: false,
  };
  const f = vi.fn<typeof fetch>(async () => ok(answer));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  const r = await a.batch([{ id: "a", method: "PUT", path: "/flags/a", body: { key: "a" } }], {
    atomic: true,
    dryRun: true,
    idempotencyKey: "k1",
  });
  expect(r.committed).toBe(false);
  expect(r.results[0]?.rolledBack).toBe(true);
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/batch?orgId=o1");
  const init = f.mock.calls[0]?.[1];
  expect(init?.method).toBe("POST");
  expect(new Headers(init?.headers).get("idempotency-key")).toBe("k1");
  expect(JSON.parse(String(init?.body))).toEqual({
    requests: [{ id: "a", method: "PUT", path: "/flags/a", body: { key: "a" } }],
    atomic: true,
    dryRun: true,
  });
  await a.batch([{ method: "GET", path: "/limits" }]);
  expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({
    requests: [{ method: "GET", path: "/limits" }],
  });
});

it("batch_not_atomic is a BatchNotAtomicError that names the requests", async () => {
  const routes = [{ id: "s", method: "PUT", path: "/schemas" }];
  const f = vi.fn<typeof fetch>(
    async () =>
      new Response(JSON.stringify({ error: "batch_not_atomic", message: "no", routes }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  const e = await a
    .batch([{ id: "s", method: "PUT", path: "/schemas" }], { atomic: true })
    .catch((x) => x);
  expect(e).toBeInstanceOf(BatchNotAtomicError);
  expect(e.routes).toEqual(routes);
  expect(e.code).toBe("batch_not_atomic");
});

it("reports a problem, lists tickets and reads one with its id escaped", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.support.info();
  await a.support.report({
    subject: "Lookups fail",
    description: "503 since 14:05",
    severity: "S2",
    requestIds: ["req_1"],
  });
  await a.support.list({ limit: 5 });
  await a.support.get("SUP-12");
  expect(f.mock.calls.map(([u, i]) => `${i?.method} ${String(u)}`)).toEqual([
    "GET https://app/api/v1/support?orgId=o1",
    "POST https://app/api/v1/support/tickets?orgId=o1",
    "GET https://app/api/v1/support/tickets?orgId=o1&limit=5",
    "GET https://app/api/v1/support/tickets/SUP-12?orgId=o1",
  ]);
  expect(JSON.parse(String(f.mock.calls[1]?.[1]?.body))).toEqual({
    subject: "Lookups fail",
    description: "503 since 14:05",
    severity: "S2",
    requestIds: ["req_1"],
  });
});

it("reads a destination's data-flow record and opens a connect session", async () => {
  const f = vi.fn<typeof fetch>(async (u) =>
    String(u).includes("format=")
      ? new Response("field,events\n", { status: 200 })
      : ok({ events: { sent: 3 } }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.destinations.dataFlow("d/1", { from: "2026-12-01", to: "2026-12-19" });
  await a.destinations.dataFlowReport({ groupId: "store_1" });
  expect(await a.destinations.dataFlowText("d1", "csv")).toBe("field,events\n");
  await a.destinations.connectSession({ groupId: "store_1", returnUrl: "https://shop.test/done" });
  const urls = f.mock.calls.map((c) => String(c[0]));
  expect(urls[0]).toBe(
    "https://app/api/v1/destinations/d%2F1/data-flow?orgId=o1&from=2026-12-01&to=2026-12-19",
  );
  expect(urls[1]).toBe(
    "https://app/api/v1/destinations/data-flow?orgId=o1&filter%5BgroupId%5D=store_1",
  );
  expect(urls[2]).toBe("https://app/api/v1/destinations/d1/data-flow?orgId=o1&format=csv");
  expect(f.mock.calls[3]?.[1]?.method).toBe("POST");
  expect(urls[3]).toBe("https://app/api/v1/destinations/connect-sessions?orgId=o1");
});

it("rights.viewToken posts the subject and org to /rights/view-token (CS-50)", async () => {
  const f = vi.fn<typeof fetch>(async () =>
    ok({
      viewToken: "t.s",
      expiresAt: "2026-12-19T10:15:00.000Z",
      url: "https://x/preferences#t=t.s",
    }),
  );
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app/" });
  const r = await a.rights.viewToken({ subject: "account:42", ttlSeconds: 600, locale: "fr" });
  expect(r.viewToken).toBe("t.s");
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/rights/view-token?orgId=o1");
  expect(f.mock.calls[0]?.[1]?.method).toBe("POST");
  expect(JSON.parse(String(f.mock.calls[0]?.[1]?.body))).toEqual({
    subject: "account:42",
    ttlSeconds: 600,
    locale: "fr",
    orgId: "o1",
  });
});

it("admin.api.<group>.<method> is the whole typed surface under stable names (DX-42)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ items: [] }));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app/" });
  await a.api.sources.list({});
  await a.api.sources.stats({ path: { id: "s/1" } });
  await a.api.keys.rotate({ path: { id: "k1" }, query: { overlapHours: 2 } });
  expect(String(f.mock.calls[0]?.[0])).toBe("https://app/api/v1/sources?orgId=o1");
  expect(String(f.mock.calls[1]?.[0])).toBe("https://app/api/v1/sources/s%2F1/stats?orgId=o1");
  expect(String(f.mock.calls[2]?.[0])).toBe(
    "https://app/api/v1/keys/k1/rotate?orgId=o1&overlapHours=2",
  );
  expect(f.mock.calls[2]?.[1]?.method).toBe("POST");
  // the same object every time, and the same call as the flat form
  expect(a.api).toBe(a.api);
  const { callAdmin } = await import("./admin.gen.js");
  await callAdmin(a, "getSourcesByIdStats", { path: { id: "s/1" } });
  expect(String(f.mock.calls[3]?.[0])).toBe(String(f.mock.calls[1]?.[0]));
});

it("a missing path parameter is an error, not a request", () => {
  const f = vi.fn<typeof fetch>(async () => ok({}));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f });
  expect(() =>
    (a.api.sources.stats as unknown as (x: unknown) => Promise<unknown>)({ path: {} }),
  ).toThrow(/path parameter id required/);
  expect(f).not.toHaveBeenCalled();
});

it("asks for the list envelope on lists and callAdmin GETs, not on other calls (DX-87)", async () => {
  const page = { items: [{ id: "k" }], total: 1, nextCursor: null };
  const f = vi.fn<typeof fetch>(async () => ok(page));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f });
  const accept = (i: number) => (f.mock.calls[i]?.[1]?.headers as Record<string, string>)?.accept;
  expect(await a.keys.list()).toEqual([{ id: "k" }]);
  await a.request("GET", "/audit/actions");
  await a.request("GET", "/keys", { op: "getKeys" });
  expect(accept(0)).toBe("application/vnd.bivrotha.list+json, application/json;q=0.9");
  expect(accept(1)).toBe("application/json");
  expect(accept(2)).toBe("application/vnd.bivrotha.list+json, application/json;q=0.9");
});

it("a list call with a limit is one page; without, it follows nextCursor (DX-87)", async () => {
  const pages = [
    { items: [1], total: 2, nextCursor: "c" },
    { items: [2], total: 2, nextCursor: null },
  ];
  const f = vi.fn<typeof fetch>(async () => ok(pages.shift()));
  const a = new Admin({ token: "t", fetch: f });
  expect(await a.notices.list({ limit: 1 })).toEqual([1]);
  expect(f).toHaveBeenCalledTimes(1);
  pages.unshift(
    { items: [1], total: 2, nextCursor: "c" },
    { items: [2], total: 2, nextCursor: null },
  );
  expect(await a.keys.list()).toEqual([1, 2]);
  expect(String(f.mock.calls.at(-1)?.[0])).toContain("cursor=c");
});

it("installs one named pack of the vocabulary (EV-47)", async () => {
  const f = vi.fn<typeof fetch>(async () => ok({ vocabulary: "1.2.0", events: [] }));
  const a = new Admin({ token: "t", orgId: "o1", fetch: f, baseUrl: "https://app" });
  await a.vocabulary.install({ pack: "marketplace", merge: true });
  await a.vocabulary.install();
  expect(String(f.mock.calls[0]?.[0])).toBe(
    "https://app/api/v1/schemas/vocabulary?orgId=o1&version=v1&merge=true&pack=marketplace",
  );
  expect(f.mock.calls[0]?.[1]?.method).toBe("POST");
  expect(String(f.mock.calls[1]?.[0])).toBe(
    "https://app/api/v1/schemas/vocabulary?orgId=o1&version=v1",
  );
});

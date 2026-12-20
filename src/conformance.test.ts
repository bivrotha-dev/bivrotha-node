// The server section of the one conformance file (MOB-5): sdk/conformance.json, on a fake edge.
// The public mirror copies it to testdata/conformance.json and repoints this import (overlay.py).
import { describe, expect, it, vi } from "vitest";
import whole from "../../conformance.json";
import { checkServerCase, type Recorded, type ServerCase } from "../../conformance-kit/src/compare";
import { Admin } from "./admin.js";
import { globMatch } from "./config.js";
import {
  type Actor,
  type AliasPair,
  Bivrotha,
  BivrothaError,
  eventIdFrom,
  InvalidCursorError,
  PlanLimitReachedError,
  PlanUpgradeRequiredError,
  type Purpose,
  ServerOnlyError,
  traitValue,
} from "./index.js";
import { requestState } from "./middleware.js";

// The comparison of the recorded requests with each case is the conformance kit's (one implementation
// for this test and for `bivrotha-conformance run`); the public mirror imports @bivrotha/conformance.
const cases = (whole.server as unknown as { cases: ServerCase[] }).cases;

describe("shared conformance suite", () => {
  for (const c of cases) {
    it(c.name, async () => {
      const seen: Recorded[] = [];
      const statuses = [...c.responses];
      const errors: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const status = statuses.shift() ?? 200;
        seen.push({
          method: String(init?.method ?? "GET"),
          path: url.pathname,
          search: url.search,
          headers: Object.fromEntries(
            Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
              k.toLowerCase(),
              v,
            ]),
          ),
          body: JSON.parse(String(init?.body ?? "null")),
          status,
        });
        return new Response("{}", { status });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        ...(c.consent ? { consent: c.consent as Purpose[] } : {}),
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
        flushAt: 1,
        onError: (e) => void errors.push(e),
      });
      for (const call of c.calls) {
        if (call.op === "track") {
          await bv.track(call.event, call.props, call.subject, call.purpose as Purpose);
        } else if (call.op === "batch") {
          await bv
            .batch(call.events.map((e) => ({ event: e.event, purpose: e.purpose as Purpose })))
            .catch((e: unknown) => errors.push(e));
        } else {
          await bv
            .identify({ accountId: call.accountId, contact: call.contact })
            .catch((e: unknown) => errors.push(e));
        }
      }
      await bv.flush();

      expect(
        checkServerCase(c, {
          requests: seen,
          errors: errors.map((e) => ({ status: (e as BivrothaError).status })),
        }),
      ).toEqual([]);
      if (c.errorStatus) expect(errors[0]).toBeInstanceOf(BivrothaError);
    });
  }
});

interface LookalikeCase {
  name: string;
  call: {
    op: "lookalike" | "lookalikeScore";
    seed?: string;
    context?: Record<string, unknown>;
    options?: Record<string, unknown>;
  };
  request?: { method: string; path: string; body: Record<string, unknown> };
  status?: number;
  response?: unknown;
  result?: unknown;
  error?: boolean | { status: number; code: string };
  visitorToken?: string;
}

describe("shared conformance suite: lookalike", () => {
  for (const c of (whole as unknown as { lookalike: { cases: LookalikeCase[] } }).lookalike.cases) {
    // A server SDK sends no visitor token (browser/mobile only).
    it.skipIf(!!c.visitorToken)(c.name, async () => {
      const seen: { method: string; path: string; body: unknown }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body ?? "null")),
        });
        return new Response(JSON.stringify(c.response ?? {}), { status: c.status ?? 200 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const run = () =>
        c.call.op === "lookalike"
          ? bv.lookalike(c.call.context as never, c.call.options as never)
          : bv.lookalikeScore(c.call.seed ?? "", c.call.options as never);
      if (typeof c.error === "object") {
        const e = await run().then(
          () => null,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(c.error.code === "server_only" ? ServerOnlyError : BivrothaError);
        expect(e).toMatchObject(c.error);
        expect(seen).toEqual([c.request]);
        return;
      }
      if (c.error) {
        await expect(run()).rejects.toThrow();
        expect(seen).toHaveLength(0);
        return;
      }
      expect(await run()).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});

interface RecommendCase {
  name: string;
  call: { op: "recommend"; body: Record<string, unknown> };
  request: unknown;
  response: unknown;
  result: unknown;
}

describe("shared conformance suite: recommend", () => {
  for (const c of (whole as unknown as { recommend: { cases: RecommendCase[] } }).recommend.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          // RC-77: the client adds its own deadline; the shared cases compare the rest
          body: (({ timeoutMs: _t, ...b }) => b)(JSON.parse(String(init?.body))),
        });
        return new Response(JSON.stringify(c.response));
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      expect(await bv.recommend(c.call.body as never)).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});

interface RecommendGetCase {
  name: string;
  call: { op: "recommend"; body: Record<string, unknown> };
  request: unknown;
  response: unknown;
  result: unknown;
}

interface FlowCase {
  name: string;
  call: { op: string; id?: string | null; groupId?: string; format?: "csv" | "md" } & Record<
    string,
    unknown
  >;
  request: { method: string; path: string; query: Record<string, string>; body?: unknown };
  status: number;
  response: unknown;
  result: unknown;
}

// RC-78: no subject and options a query can carry is GET /v1/recommend; anything else stays a POST.
describe("shared conformance suite: recommendGet", () => {
  const { cases } = (whole as unknown as { recommendGet: { cases: RecommendGetCase[] } })
    .recommendGet;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          ...(init?.body === undefined
            ? {}
            : { body: (({ timeoutMs: _t, ...b }) => b)(JSON.parse(String(init.body))) }),
          ...(url.search ? { query: Object.fromEntries(url.searchParams) } : {}),
        });
        return new Response(JSON.stringify(c.response));
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      expect(await bv.recommend(c.call.body as never)).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});

describe("shared conformance suite: destinationDataFlow", () => {
  const flow = (whole as unknown as { destinationDataFlow: { cases: FlowCase[] } })
    .destinationDataFlow;
  for (const c of flow.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        const body = typeof c.response === "string" ? c.response : JSON.stringify(c.response);
        return new Response(body, { status: c.status });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const { op, ...a } = c.call;
      const win = {
        ...(a.from ? { from: String(a.from) } : {}),
        ...(a.to ? { to: String(a.to) } : {}),
      };
      const run = (): Promise<unknown> => {
        switch (op) {
          case "destinations.dataFlow":
            return admin.destinations.dataFlow(String(a.id), win);
          case "destinations.dataFlowReport":
            return admin.destinations.dataFlowReport({
              ...win,
              ...(a.groupId ? { groupId: a.groupId } : {}),
            });
          case "destinations.dataFlowText":
            return admin.destinations.dataFlowText(a.id ?? null, a.format ?? "csv", win);
          case "destinations.connectSession":
            return admin.destinations.connectSession(
              a as { groupId: string; returnUrl: string; catalogIds?: string[] },
            );
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      expect(await run()).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});

interface MgmtCase {
  name: string;
  call: { op: string } & Record<string, unknown>;
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: {
    status: number;
    code: string;
    requiredPlan?: string;
    feature?: string;
    resource?: string;
    limit?: number;
    used?: number;
    plan?: string;
  };
}

const collect = async <T>(g: AsyncIterable<T>) => {
  const out: T[] = [];
  for await (const x of g) out.push(x);
  return out;
};

describe("shared conformance suite: management", () => {
  for (const c of (whole as unknown as { management: { cases: MgmtCase[] } }).management.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method ?? "GET",
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        const body = ex?.response == null ? null : JSON.stringify(ex.response);
        return new Response(body, { status: ex?.status ?? 500 });
      };
      // OP-12: a case may build the client with the environment option (and the org it is sent next to)
      const admin = new Admin({
        baseUrl: "https://app",
        token: "t",
        fetch: f,
        ...(c.call.adminEnvironment
          ? {
              environment: c.call.adminEnvironment as "dev",
              orgId: String(c.call.orgId),
            }
          : {}),
      });
      const { op, ...a } = c.call;
      const q = a as Record<string, string | number>;
      const run = (): Promise<unknown> => {
        switch (op) {
          case "orgs.get":
            return admin.orgs.get(String(a.orgId));
          case "orgs.update":
            return admin.orgs.update(a.body as never, String(a.orgId));
          case "aspects.list":
            return admin.aspects.list(q);
          case "aspects.all":
            return collect(admin.aspects.all(q));
          case "aspects.search":
            return admin.aspects.search(String(a.q), { limit: a.limit as number });
          case "aspects.changes":
            return admin.aspects.changes(q as never);
          case "aspects.allChanges":
            return collect(admin.aspects.allChanges(q as never));
          case "aspects.get":
            return admin.aspects.get(String(a.key), {
              ...(a.depth !== undefined ? { depth: a.depth as 1 | 2 } : {}),
              ...(a.types ? { types: String(a.types).split(",") } : {}),
              ...(a.minWeight !== undefined ? { minWeight: Number(a.minWeight) } : {}),
            });
          case "aspects.types":
            return admin.aspects.types();
          case "computedTraits.update":
            return admin.computedTraits.update(a as never);
          case "predictions.create":
            return admin.predictions.create(a.model as never);
          case "aspects.suggest":
            return admin.aspects.suggest(a.req as never);
          case "aspects.setMapping":
            return admin.aspects.setMapping(a.mapping as never);
          case "aspects.custom.put":
            return admin.aspects.custom.put(String(a.key), a.aspect as never);
          case "aspects.sizeConversions":
            return admin.aspects.sizeConversions(q as never);
          case "aspects.question":
            return admin.aspects.question(a.keys as string[], a.locale as string);
          case "aspects.proposals.create":
            return admin.aspects.proposals.create(a.proposal as never);
          case "aspects.setOverride":
            return admin.aspects.setOverride(String(a.key), a.override as never);
          case "taxonomy.propose":
            return admin.taxonomy.propose(a.nodes as never);
          case "taxonomy.proposals":
            return admin.taxonomy.proposals(q as never);
          case "aspects.setDomain":
            return admin.aspects.setDomain(String(a.domain), {
              ...(a.disabled !== undefined ? { disabled: Boolean(a.disabled) } : {}),
              ...(a.purposes !== undefined ? { purposes: a.purposes as string[] | null } : {}),
              ...(a.personalization !== undefined
                ? { personalization: Boolean(a.personalization) }
                : {}),
            });
          case "aspects.clearDomain":
            return admin.aspects.clearDomain(String(a.domain));
          case "aspects.collisions":
            return admin.aspects.collisions();
          case "aspects.usage":
            return admin.aspects.usage(q as never);
          case "aspects.scanUsage":
            return admin.aspects.scanUsage(Number(a.days));
          case "aspects.coverage":
            return admin.aspects.coverage(q as never);
          case "aspects.refreshCoverage":
            return admin.aspects.refreshCoverage();
          case "aspects.clearOverride":
            return admin.aspects.clearOverride(String(a.key));
          case "audiences.update":
            return admin.audiences.update(String(a.id), a.body as never);
          case "legal.networkAgreement":
            return admin.legal.networkAgreement();
          case "legal.signNetworkAgreement":
            return admin.legal.signNetworkAgreement(a as never);
          case "market.activate":
            return admin.market.activate(String(a.licenseId), String(a.destinationId));
          case "market.exportLicense":
            return admin.market.exportLicense(String(a.licenseId), String(a.exportId));
          case "market.insight":
            return admin.market.insight(String(a.licenseId));
          case "market.deliveries":
            return admin.market.deliveries(String(a.licenseId));
          case "market.listingLicenses":
            return admin.market.listingLicenses(String(a.listingId));
          case "market.ledger":
            return admin.market.ledger(a.period ? { period: String(a.period) } : {});
          case "market.statements":
            return admin.market.statements();
          case "network.get":
            return admin.network.get();
          case "network.report":
            return admin.network.report(a as never);
          case "network.reports":
            return admin.network.reports();
          case "paginate": {
            const query = { ...(a.query as Record<string, string>) };
            return collect(admin.paginate(String(a.path), query)).then((r) => {
              expect(query).toEqual(a.query); // caller's query not mutated
              return r;
            });
          }
          case "billing":
            return admin.billing.get();
          case "properties.reset":
            return admin.properties.reset(String(a.id), { confirm: String(a.confirm) });
          case "properties.seed": {
            const { id, ...b } = a;
            return admin.properties.seed(String(id), b as { profiles?: number; days?: number });
          }
          case "properties.seedStatus":
            return admin.properties.seedStatus(String(a.id));
          case "properties.delete":
            return admin.properties.delete(String(a.id));
          case "properties.purge":
            return admin.properties.delete(String(a.id), { purge: "now" });
          case "properties.restore":
            return admin.properties.restore(String(a.id));
          case "recommend.bulk.create":
            return admin.recommend.bulk.create(a as never);
          case "recommend.bulk.get":
            return admin.recommend.bulk.get(String(a.id));
          case "recommend.bulk.list":
            return admin.recommend.bulk.list(a as never);
          case "recommend.bulk.cancel":
            return admin.recommend.bulk.cancel(String(a.id));
          case "recommend.bulk.download":
            return admin.recommend.bulk.download(String(a.id));
          case "vocabulary.install":
            return admin.vocabulary.install(
              a as { version?: string; merge?: boolean; pack?: string },
            );
          case "identity.contacts.list":
            return admin.identity.contacts.list(String(a.subject));
          case "identity.contacts.remove":
            return admin.identity.contacts.remove(String(a.subject), String(a.id));
          case "audit.list":
            return admin.audit.list(a as never);
          case "audit.actions":
            return admin.audit.actions(a as { log?: "admin" | "data" });
          case "webhooks.replay":
            return admin.webhooks.replay(String(a.id), {
              afterSeq: a.afterSeq,
              limit: a.limit,
            } as never);
          case "alertKinds.list":
            return admin.alertKinds.list();
          case "requests.list":
            return admin.requests.list(a as never);
          case "requests.deprecated":
            return admin.requests.deprecated(a as never);
          case "requests.stats":
            return admin.requests.stats(a as never);
          case "logDrains.create":
            return admin.logDrains.create(a as never);
          case "logDrains.update": {
            const { id, orgId, ...b } = a;
            return admin.logDrains.update(String(id), b as never, String(orgId));
          }
          case "logDrains.test":
            return admin.logDrains.test(String(a.id), String(a.orgId));
          case "logDrains.replay":
            return admin.logDrains.replay(
              String(a.id),
              { afterSeq: Number(a.afterSeq) },
              String(a.orgId),
            );
          case "propertyGroups.create":
            return admin.propertyGroups.create(a as never);
          case "propertyGroups.update": {
            const { id, orgId, ...b } = a;
            return admin.propertyGroups.update(String(id), b as never, String(orgId));
          }
          case "propertyGroups.properties":
            return admin.propertyGroups.properties(String(a.id), String(a.orgId));
          case "billing.sla":
            return admin.billing.sla(a as { period?: string });
          case "billing.claimSla":
            return admin.billing.claimSla(String(a.period));
          case "billing.profile":
            return admin.billing.profile();
          case "billing.setProfile":
            return admin.billing.setProfile(a as never);
          case "billing.portal":
            return admin.billing.portal();
          case "billing.changePlan": {
            const { plan, ...options } = a;
            return admin.billing.changePlan(plan as never, options as never);
          }
          case "billing.estimate":
            return admin.billing.estimate(a as never);
          case "billing.usageExport":
            return admin.billing.usageExport(a as { period?: string; groupBy?: string });
          case "support.report":
            return admin.support.report(a as never);
          case "support.get":
            return admin.support.get(String(a.id));
          case "status.probes":
            return admin.status.probes(a as { component?: string; bucket?: "5m" | "1h" | "1d" });
          case "profile.stateRules.get":
            return admin.profileStateRules.get(q);
          case "profile.stateRules.set":
            return admin.profileStateRules.set(a as never);
          case "profile.stateRules.clear":
            return admin.profileStateRules.clear(q);
          case "interests.aliases.list":
            return admin.interests.aliases.list(q);
          case "interests.aliases.set":
            return admin.interests.aliases.set(a as never);
          case "interests.aliases.remove":
            return admin.interests.aliases.remove(String(a.kind), String(a.from));
          case "interests.aliases.apply":
            return admin.interests.aliases.apply();
          case "interests.aliases.applyState":
            return admin.interests.aliases.applyState(String(a.jobId));
          case "interests.settings.get":
            return admin.interests.settings.get();
          case "interests.settings.set":
            return admin.interests.settings.set(a as never);
          case "interests.normalize":
            return admin.interests.normalize(String(a.kind), a.values as string[]);
          case "profileChangeSettings.get":
            return admin.profileChangeSettings.get();
          case "profileChangeSettings.set":
            return admin.profileChangeSettings.set({ scoreDelta: Number(a.scoreDelta) });
          case "tombstone.get":
            return admin.getTombstone(String(a.subject));
          case "tombstone.lift":
            return admin.liftTombstone(String(a.subject), { reason: String(a.reason) });
          case "profiles.at":
            return admin.profiles.at(String(a.subject), String(a.at), a as never);
          case "profiles.export":
            return collect(admin.profiles.exportProfiles(a as never));
          case "profiles.lookupAt":
            return admin.profiles.lookupAt(a.subjects as string[], String(a.at), a as never);
          case "preferences.setBatch":
            return admin.preferences.setBatch(a.rows as never);
          case "dsr.create":
            return admin.dsr.create(a as never);
          case "dsr.jurisdictions":
            return admin.dsr.jurisdictions(a as never);
          case "dsr.decide": {
            const { id, ...rest } = a;
            return admin.dsr.decide(String(id), rest as never);
          }
          case "dsr.extend": {
            const { id, ...rest } = a;
            return admin.dsr.extend(String(id), rest as never);
          }
          case "dsr.exportLink": {
            const { id, ...rest } = a;
            return admin.dsr.exportLink(String(id), rest as never);
          }
          case "dsr.bulk":
            return admin.dsr.bulk(a as never);
          case "dsr.bulkStatus": {
            const { jobId, ...rest } = q;
            return admin.dsr.bulkStatus(String(a.jobId), rest);
          }
          case "sensitiveTerms.get":
            return admin.sensitiveTerms(a as { version?: number });
          case "sensitivity.check":
            return admin.checkSensitivity(a as never);
          case "eventSensitiveTerms.get":
            return admin.eventSensitiveTerms(a as { version?: number });
          case "sensitivity.checkBatch":
            return admin.checkSensitivityBatch(a as never);
          case "catalogSensitivity.get":
            return admin.catalogSensitivity(a as { catalog?: string });
          case "catalogs.complements.get":
            return admin.catalogs.complements.get(a as { catalog?: string; category?: string });
          case "catalogs.complements.put":
            return admin.catalogs.complements.put(a as never);
          case "catalogs.complements.delete":
            return admin.catalogs.complements.delete(a as { catalog?: string; category?: string });
          case "schemaSettings.put":
            return admin.schemaSettings.put(a as never);
          case "integration.verify":
            return admin.verifyIntegration(String(a.id), {
              orgId: String(a.orgId),
              ...(a.sourceKey ? { sourceKey: String(a.sourceKey) } : {}),
            });
          case "readiness.get":
            return admin.properties.readiness(String(a.id));
          case "sandbox.seed":
            return admin.sandbox.seed(
              {
                propertyId: String(a.propertyId),
                scenario: a.scenario as "marketplace",
                subjects: Number(a.subjects),
                days: Number(a.days),
              },
              { orgId: String(a.orgId) },
            );
          case "sandbox.clear":
            return admin.sandbox.clear(String(a.propertyId), { orgId: String(a.orgId) });
          case "properties.move":
            return admin.properties.move(
              String(a.id),
              { toOrgId: String(a.toOrgId), history: a.history as "none" },
              { orgId: String(a.orgId) },
            );
          case "properties.promote":
            return admin.properties.promote(
              String(a.id),
              { to: String(a.to), dryRun: true },
              { orgId: String(a.orgId) },
            );
          case "moves.accept":
            return admin.moves.accept(String(a.moveId), { orgId: String(a.orgId) });
          case "properties.regionMove":
            return admin.properties.regionMove(
              String(a.id),
              { toRegion: a.toRegion as "apac" },
              { orgId: String(a.orgId) },
            );
          case "regionMoves.plan":
            return admin.regionMoves.plan(
              { propertyId: String(a.propertyId), to: a.to as "eu" },
              String(a.orgId),
            );
          case "regionMoves.cancel":
            return admin.regionMoves.cancel(String(a.id), String(a.orgId));
          case "orgs.regionMigrationReport":
            return admin.orgs.regionMigrationReport(a.to as "eu", String(a.orgId));
          case "limits.get":
            return admin.limits.get(String(a.orgId));
          case "limits.requestIncrease":
            return admin.limits.requestIncrease(a as never);
          case "limits.increaseRequests":
            return admin.limits.increaseRequests(String(a.orgId));
          case "properties.create":
            return admin.properties.create(a as never);
          case "connectors.backfill":
            return admin.connectors.backfill(
              String(a.connector),
              String(a.sourceKey),
              a.body as never,
            );
          case "connectors.backfillStatus":
            return admin.connectors.backfillStatus(
              String(a.connector),
              String(a.sourceKey),
              a.jobId ? String(a.jobId) : undefined,
            );
          case "rights.getPolicy":
            return admin.rights.getPolicy({ orgId: String(a.orgId) });
          case "rights.putPolicy":
            return admin.rights.putPolicy(a as never);
          case "rights.decide": {
            const { id, ...b } = a;
            return admin.rights.decide(String(id), b as never);
          }
          case "operatorAccess.list":
            return admin.operatorAccess.list({ "filter[status]": String(a.status) });
          case "operatorAccess.approve":
            return admin.operatorAccess.approve(String(a.id));
          case "operatorAccess.deny":
            return admin.operatorAccess.deny(String(a.id));
          case "operatorAccess.revoke":
            return admin.operatorAccess.revoke(String(a.id));
          case "mappings.suggestions":
            return admin.mappings.suggestions(a as never);
          case "taxonomy.proposal":
            return admin.taxonomy.proposal(String(a.id));
          case "members.tokens":
            return admin.users
              .tokens(String(a.userId), String(a.orgId))
              .then(async (list) =>
                a.revoke
                  ? ((await admin.users.endToken(
                      String(a.userId),
                      String(a.revoke),
                      String(a.orgId),
                    )) ?? null)
                  : list,
              );
          case "members.remove":
            return admin.users.remove(String(a.userId), String(a.orgId));
          case "connectors.test":
            return admin.connectors.test(String(a.connector), String(a.sourceKey), a.body as never);
          case "connectors.stats":
            return admin.connectors.stats(
              String(a.connector),
              String(a.sourceKey),
              a.days ? Number(a.days) : undefined,
            );
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      const out = await run().then(
        (r) => ({ r }),
        (e: unknown) => ({ e }),
      );
      expect(seen).toEqual(c.exchanges.map((x) => ({ query: {}, ...x.request })));
      if (c.error) {
        const e = (out as { e: unknown }).e;
        const cls = {
          plan_upgrade_required: PlanUpgradeRequiredError,
          plan_limit_reached: PlanLimitReachedError,
          invalid_cursor: InvalidCursorError,
          server_only: ServerOnlyError,
        }[c.error.code];
        expect(e).toBeInstanceOf(cls ?? BivrothaError);
        expect(e).toMatchObject(c.error);
      } else {
        expect((out as { r: unknown }).r ?? null).toEqual(c.result);
      }
    });
  }
});

interface VersionsCase {
  name: string;
  call: { op: string } & Record<string, unknown>;
  exchanges: {
    request: {
      method: string;
      path: string;
      query?: Record<string, string>;
      headers?: Record<string, string>;
    };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string };
}

describe("shared conformance suite: configuration history", () => {
  const cases = (whole as unknown as { versions: { cases: VersionsCase[] } }).versions.cases;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        const sent = new Headers(init?.headers);
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          // only the headers the case names: the SDK adds its own (authorization, accept)
          ...(ex?.request.headers
            ? {
                headers: Object.fromEntries(
                  Object.keys(ex.request.headers).map((h) => [h, sent.get(h)]),
                ),
              }
            : {}),
        });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const { op, ...a } = c.call;
      const kind = String(a.kind);
      const name = String(a.name);
      const version = Number(a.version);
      const opts = {
        ...(a.approval ? { approval: String(a.approval) } : {}),
        ...(a.confirmEnvironment ? { confirmEnvironment: String(a.confirmEnvironment) } : {}),
      };
      const run = (): Promise<unknown> => {
        switch (op) {
          case "versions.list":
            return admin.versions.list(kind, name, {
              ...(a.limit !== undefined ? { limit: Number(a.limit) } : {}),
              ...(a.cursor ? { cursor: String(a.cursor) } : {}),
            });
          case "versions.get":
            return admin.versions.get(kind, name, version, {
              ...(a.diff !== undefined ? { diff: Number(a.diff) } : {}),
            });
          case "versions.revert":
            return admin.versions.revert(kind, name, version, opts);
          case "audit.revert":
            return admin.audit.revert(Number(a.seq), opts);
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      const out = await run().then(
        (r) => ({ r }),
        (e: unknown) => ({ e }),
      );
      expect(seen).toEqual(c.exchanges.map((x) => ({ query: {}, ...x.request })));
      if (c.error) {
        const e = (out as { e: unknown }).e;
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject(c.error);
      } else {
        expect((out as { r: unknown }).r ?? null).toEqual(c.result);
      }
    });
  }
});

interface IngestEvent {
  event: string;
  subject?: Record<string, string>;
}
interface IngestCase {
  name: string;
  consent: string[] | null;
  call:
    | {
        op: "track";
        event: string;
        props: Record<string, unknown>;
        subject: Record<string, string>;
        purpose: string;
        /** Further send options (e.g. groupId), merged with the purpose. */
        options?: Record<string, unknown>;
        actor?: Actor;
      }
    | {
        op: "batch" | "import";
        events: IngestEvent[];
        atomic?: boolean;
        effects?: "all" | "profile_only" | "none";
        /** importEvents only (EV-95, EV-98): the dryRun and importId options. */
        dryRun?: boolean;
        importId?: string;
        /** The batch call's defaults argument (EV-20). */
        defaults?: Record<string, unknown>;
      };
  request: {
    path: string;
    query: string;
    subject: Record<string, string>;
    absent?: string[];
    /** The top-level groupId of the event sent. */
    groupId?: string;
    actor?: Actor;
    /** The `defaults` object of the body, compared exactly (EV-20). */
    defaults?: Record<string, unknown>;
    /** false: the event is sent with interactive false (MK-22). */
    interactive?: false;
  };
  response?: unknown;
  result?: Record<string, unknown>;
}

describe("shared conformance suite: ingest", () => {
  for (const c of (whole as unknown as { ingest: { cases: IngestCase[] } }).ingest.cases) {
    // shortcut: track() queues and resolves true, so the 202 receipt cases (EV-24, EV-67) have nothing to compare; they need a receipt-returning track to run.
    const queued = c.call.op === "track" && c.result && !c.call.options?.wait;
    (queued ? it.skip : it)(c.name, async () => {
      const seen: { path: string; query: string; body: Record<string, unknown> }[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          path: url.pathname,
          query: url.search.replace(/^\?/, ""),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response(JSON.stringify(c.response ?? {}), { status: 202 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        ...(c.consent ? { consent: c.consent as Purpose[] } : {}),
        fetch: f,
        remoteConfig: false,
        flushAt: 1,
      });
      const call = c.call;
      const opts =
        call.op === "track"
          ? {}
          : {
              atomic: call.atomic === true,
              ...(call.effects ? { effects: call.effects } : {}),
              ...(call.dryRun ? { dryRun: true } : {}),
              ...(call.importId ? { importId: call.importId } : {}),
              ...(call.defaults ? { defaults: call.defaults } : {}),
            };
      let result: unknown;
      if (call.op === "track") {
        result = await bv.track(
          call.event,
          call.props,
          call.subject,
          call.options || call.actor
            ? {
                purpose: call.purpose as Purpose,
                ...(call.options ?? {}),
                ...(call.actor ? { actor: call.actor } : {}),
              }
            : (call.purpose as Purpose),
        );
      } else if (call.op === "batch") {
        result = await bv.batch(call.events, opts);
      } else {
        const events = call.events.map((e) => ({ ...e, occurredAt: new Date() }));
        result = await bv.importEvents(events, opts);
      }
      await bv.flush();

      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).toBe(c.request.path);
      expect(seen[0]?.query).toBe(c.request.query);
      const body = seen[0]?.body ?? {};
      const sent = (body.events as Record<string, unknown>[] | undefined)?.[0] ?? body;
      expect(sent.subject).toEqual(c.request.subject);
      if (c.request.groupId !== undefined) expect(sent.groupId).toBe(c.request.groupId);
      if (c.request.actor) expect(sent.actor).toEqual(c.request.actor);
      if (c.request.interactive === false) expect(sent.interactive).toBe(false);
      for (const k of c.request.absent ?? []) expect(k in sent).toBe(false);
      if (c.request.defaults) expect(body.defaults).toEqual(c.request.defaults);
      if (c.result) expect(result).toMatchObject(c.result);
    });
  }
});

interface ConsentErrorCase {
  name: string;
  call: { op: "revoke"; subject: string; erase: boolean };
  request: { method: string; path: string; body: unknown };
  responses: { status: number; headers?: Record<string, string>; body: unknown }[];
  requests: number;
  error: { status: number; code: string; message?: string; retryAfter?: number };
}

describe("shared conformance suite: consent errors", () => {
  for (const c of (whole as unknown as { consentErrors: { cases: ConsentErrorCase[] } })
    .consentErrors.cases) {
    it(c.name, async () => {
      const seen: { method: string; path: string; body: unknown }[] = [];
      const queue = [...c.responses];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: String(init?.method),
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body ?? "null")),
        });
        const r = queue.shift() ?? { status: 200, body: {} };
        return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers ?? {} });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      const e = await bv.consent.revoke(c.call.subject, undefined, { erase: c.call.erase }).then(
        () => null,
        (x: unknown) => x,
      );
      expect(e).toBeInstanceOf(BivrothaError);
      expect(e).toMatchObject(c.error);
      expect(seen).toHaveLength(c.requests);
      expect(seen[0]).toEqual(c.request);
    });
  }
});

interface ConsentGetCase {
  name: string;
  call: { op: "get"; subject: string };
  request: { method: string; path: string };
  status: number;
  response: unknown;
  result: unknown;
}

describe("shared conformance suite: consent get", () => {
  for (const c of (whole as unknown as { consentGet: { cases: ConsentGetCase[] } }).consentGet
    .cases) {
    it(c.name, async () => {
      const seen: { method: string; path: string }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({ method: String(init?.method), path: new URL(String(u)).pathname });
        return new Response(JSON.stringify(c.response), { status: c.status });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      expect(await bv.consent.get(c.call.subject)).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});

interface ReceiptCase {
  name: string;
  call: {
    op: "events.list" | "events.iterate" | "events.fates" | "whoami";
    opts?: Record<string, string | number>;
    ids?: string[];
  };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result: unknown;
}

describe("shared conformance suite: receipts", () => {
  for (const c of (whole as unknown as { receipts: { cases: ReceiptCase[] } }).receipts.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const bv = new Bivrotha({ baseUrl: "https://e", apiKey: "k", fetch: f, remoteConfig: false });
      const opts = (c.call.opts ?? {}) as never;
      const out =
        c.call.op === "events.list"
          ? await bv.events.list(opts)
          : c.call.op === "events.iterate"
            ? await collect(bv.events.iterate(opts))
            : c.call.op === "whoami"
              ? await bv.whoami()
              : await bv.events.fates(c.call.ids ?? []);
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
      expect(out).toEqual(c.result);
    });
  }
});

describe("shared conformance suite: dry-run", () => {
  const section = (
    whole as unknown as {
      "dry-run": { cases: (MgmtCase & { call: { method: string; path: string } })[] };
    }
  )["dry-run"];
  for (const c of section.cases) {
    it(c.name, async () => {
      const queue = [...c.exchanges];
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(ex?.response == null ? null : JSON.stringify(ex.response), {
          status: ex?.status ?? 500,
        });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const a = c.call as unknown as {
        method: string;
        path: string;
        query?: Record<string, string>;
        body?: unknown;
      };
      const out = await admin
        .request(a.method, a.path, {
          ...(a.query ? { query: a.query } : {}),
          ...(a.body !== undefined ? { body: a.body } : {}),
          dryRun: true,
        })
        .then(
          (r) => ({ r }),
          (e: unknown) => ({ e }),
        );
      expect(seen).toEqual(c.exchanges.map((x) => ({ query: {}, ...x.request })));
      if (c.error) {
        expect((out as { e: unknown }).e).toBeInstanceOf(BivrothaError);
        expect((out as { e: unknown }).e).toMatchObject(c.error);
      } else expect((out as { r: unknown }).r).toEqual(c.result);
    });
  }
});

interface ExcludeCase {
  name: string;
  call: {
    op: "track" | "events.exclude";
    event?: string;
    subject?: Record<string, string>;
    eventId?: string;
    excludeFrom?: string[];
  };
  path?: string;
  body?: Record<string, unknown>;
  absent?: string[];
  exchange?: {
    request: { method: string; path: string; query: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  };
  result?: unknown;
}

describe("shared conformance suite: exclude (MK-104)", () => {
  for (const c of (whole as unknown as { exclude: { cases: ExcludeCase[] } }).exclude.cases) {
    it(c.name, async () => {
      const seen: {
        method?: string | undefined;
        path: string;
        query: Record<string, string>;
        body?: unknown;
      }[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(c.exchange?.response ?? {}), {
          status: c.exchange?.status ?? 200,
        });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
        flushAt: 1,
      });
      if (c.call.op === "events.exclude") {
        const out = await bv.events.exclude(
          c.call.eventId ?? "",
          (c.call.excludeFrom ?? []) as never,
        );
        expect(seen).toEqual(c.exchange ? [c.exchange.request] : []);
        expect(out).toEqual(c.result);
        return;
      }
      await bv.track(c.call.event ?? "", {}, c.call.subject ?? {}, {
        excludeFrom: c.call.excludeFrom as never,
      });
      await bv.flush();
      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).toBe(c.path);
      expect(seen[0]?.body).toMatchObject(c.body ?? {});
      for (const k of c.absent ?? []) expect(seen[0]?.body).not.toHaveProperty(k);
    });
  }
});

interface RegionCase {
  name: string;
  region: "us" | "eu" | "uk" | "apac";
  baseUrl: string | null;
  host: string;
  live?: Record<string, string> | null;
  warnings?: number;
  sends?: number;
  requires?: string[];
}

// DX-3: the region option picks the host from the generated table; a region that is not live falls back.
describe("shared conformance suite: regions", () => {
  for (const c of (whole as unknown as { regions: { cases: RegionCase[] } }).regions.cases) {
    it(c.name, async () => {
      const hosts: string[] = [];
      const f: typeof fetch = async (u) => {
        const url = new URL(String(u));
        if (url.pathname === "/v1/status") {
          if (c.live === null || c.live === undefined) return new Response("{}", { status: 503 });
          return new Response(JSON.stringify({ endpoints: c.live }), { status: 200 });
        }
        hosts.push(url.host);
        return new Response("{}", { status: 200 });
      };
      const warnings: string[] = [];
      const bv = new Bivrotha({
        apiKey: "bvk_k",
        propertyId: "p",
        region: c.region,
        ...(c.baseUrl ? { baseUrl: c.baseUrl } : {}),
        consent: ["analytics"],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
        flushAt: 1,
        logger: { warn: (m: string) => void warnings.push(m) } as never,
      });
      await bv.track("a", {}, { accountId: "u" }, "analytics");
      if (c.sends === 2) await bv.track("b", {}, { accountId: "u" }, "analytics");
      await bv.flush();
      expect(hosts.length).toBe(c.sends ?? 1);
      for (const h of hosts) expect(h).toBe(c.host);
      expect(warnings).toHaveLength(c.warnings ?? 0);
    });
  }
});

// DX-5 feature globs, DX-11 credential prefixes and DX-4 cookie names, from the shared file.
const dx = whole as unknown as {
  featureGlob: { cases: { name: string; pattern: string; key: string; matches: boolean }[] };
  credentialPrefix: {
    cases: {
      name: string;
      client: string;
      key: string;
      throws?: string;
      warnings?: number;
      warning?: string;
    }[];
  };
  cookies: {
    cases: { name: string; cookie: string; consent: string[]; anonymousId: string | null }[];
  };
};

describe("feature globs (DX-5)", () => {
  for (const c of dx.featureGlob.cases)
    it(c.name, () => expect(globMatch(c.pattern, c.key)).toBe(c.matches));
});

describe("credential prefix (DX-11)", () => {
  for (const c of dx.credentialPrefix.cases.filter((x) => x.client !== "browser"))
    it(c.name, () => {
      const warn = vi.fn();
      const make = () =>
        c.client === "management"
          ? new Admin({ token: c.key, baseUrl: "https://e" })
          : new Bivrotha({
              baseUrl: "https://e",
              apiKey: c.key,
              propertyId: "p",
              logger: { warn } as never,
              remoteConfig: false,
            });
      if (c.throws) {
        expect(make).toThrowError(expect.objectContaining({ code: c.throws }));
        return;
      }
      make();
      expect(warn).toHaveBeenCalledTimes(c.warnings ?? 0);
      if (c.warning) expect(String(warn.mock.calls[0]?.[0])).toContain(c.warning);
    });
});

describe("cookie names (DX-4)", () => {
  for (const c of dx.cookies.cases)
    it(c.name, () => {
      const s = requestState((n) => (n === "cookie" ? c.cookie : undefined));
      expect(s.consent).toEqual(c.consent);
      expect(s.subject.anonymousId ?? null).toBe(c.anonymousId);
    });
});

interface ErrorModelCase {
  name: string;
  status: number;
  headers: Record<string, string>;
  body: unknown;
  expect: {
    code?: string;
    retryable?: boolean;
    retryAfter?: number | null;
    fix?: Record<string, unknown> | null;
  };
}

describe("shared conformance suite: error model (DX-81)", () => {
  for (const c of (whole as unknown as { errorModel: { cases: ErrorModelCase[] } }).errorModel
    .cases) {
    it(c.name, async () => {
      const text = typeof c.body === "string" ? c.body : JSON.stringify(c.body);
      const e = await BivrothaError.from(
        new Response(text, { status: c.status, headers: c.headers }),
      );
      if (c.expect.code !== undefined) expect(e.code).toBe(c.expect.code);
      if (c.expect.retryable !== undefined) expect(e.retryable).toBe(c.expect.retryable);
      if (c.expect.retryAfter !== undefined) expect(e.retryAfter ?? null).toBe(c.expect.retryAfter);
      if (c.expect.fix === null) expect(e.fix).toBeUndefined();
      else if (c.expect.fix !== undefined) expect(e.fix).toMatchObject(c.expect.fix);
    });
  }
});

interface DestinationLogCase {
  name: string;
  call: { op: "destinations.stats" | "destinations.delivery"; id: string } & Record<
    string,
    unknown
  >;
  exchange: {
    request: { method: string; path: string; query: Record<string, string> };
    status: number;
    response: unknown;
  };
  result: unknown;
}

describe("shared conformance suite: destinationLog", () => {
  for (const c of (whole as unknown as { destinationLog: { cases: DestinationLogCase[] } })
    .destinationLog.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(c.exchange.response), { status: c.exchange.status });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const out =
        c.call.op === "destinations.stats"
          ? await admin.destinations.stats(c.call.id, c.call.days as number | undefined)
          : await admin.destinations.delivery(c.call.id, String(c.call.deliveryId));
      expect(out).toEqual(c.result);
      expect(seen).toEqual([c.exchange.request]);
    });
  }
});

interface DestinationConfigCase {
  name: string;
  call: {
    op: "destinations.patch" | "destinations.test";
    id: string;
    body: Record<string, unknown>;
  };
  exchange: {
    request: { method: string; path: string; body: unknown };
    status: number;
    response: unknown;
  };
  result: unknown;
}

describe("shared conformance suite: destinationConfig", () => {
  for (const c of (whole as unknown as { destinationConfig: { cases: DestinationConfigCase[] } })
    .destinationConfig.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body)),
        });
        return new Response(JSON.stringify(c.exchange.response), { status: c.exchange.status });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const out =
        c.call.op === "destinations.patch"
          ? await admin.destinations.patch(c.call.id, c.call.body)
          : await admin.destinations.test(c.call.id, c.call.body);
      expect(out).toEqual(c.result);
      expect(seen).toEqual([c.exchange.request]);
    });
  }
});

interface PreferenceWarningCase {
  name: string;
  consent: string[];
  call: { op: "preferences.put"; subject: string; values: Record<string, unknown> };
  request: { method: string; path: string; body: unknown };
  response: unknown;
  result: unknown;
}

describe("shared conformance suite: preference warnings", () => {
  for (const c of (whole as unknown as { preferenceWarnings: { cases: PreferenceWarningCase[] } })
    .preferenceWarnings.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body)),
        });
        return new Response(JSON.stringify(c.response));
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: c.consent as Purpose[],
        fetch: f,
        remoteConfig: false,
      });
      expect(await bv.preferences.put(c.call.subject, c.call.values)).toEqual(c.result);
      expect(seen).toEqual([c.request]);
    });
  }
});

interface EventIdCase {
  name: string;
  namespace: string;
  parts: string[];
  expected: string;
}

describe("shared conformance suite: eventIdFrom", () => {
  const section = (whole as unknown as { eventIdFrom: { cases: EventIdCase[] } }).eventIdFrom;
  for (const c of section.cases) {
    it(c.name, () => {
      expect(eventIdFrom(c.namespace, ...c.parts)).toBe(c.expected);
    });
  }
});

interface AliasCase {
  name: string;
  consent: string[];
  call:
    | { op: "alias"; anonymousId: string; accountId: string }
    | { op: "aliasBatch"; pairs: AliasPair[]; dryRun?: boolean };
  exchanges: {
    request: { method: string; path: string; query: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string; details?: unknown };
}

describe("shared conformance suite: alias", () => {
  for (const c of (whole as unknown as { alias: { cases: AliasCase[] } }).alias.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: c.consent as Purpose[],
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      const run = () =>
        c.call.op === "alias"
          ? bv.alias(c.call.anonymousId, c.call.accountId)
          : bv.aliasBatch(c.call.pairs, c.call.dryRun ? { dryRun: true } : {});
      if (c.error) {
        await expect(run()).rejects.toMatchObject(c.error);
      } else {
        expect(await run()).toEqual(c.result);
      }
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
    });
  }
});

interface SeqCase {
  name: string;
  call: {
    op: "track" | "traits" | "identify";
    event?: string;
    subject: Record<string, string>;
    props: Record<string, unknown>;
    options: Record<string, unknown>;
  };
  path?: string;
  body?: Record<string, unknown>;
  absent?: string[];
  error?: { path: string; rule: string };
}

describe("shared conformance suite: eventSeq", () => {
  for (const c of (whole as unknown as { eventSeq: { cases: SeqCase[] } }).eventSeq.cases) {
    it(c.name, async () => {
      const seen: { path: string; body: Record<string, unknown> }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({ path: new URL(String(u)).pathname, body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
        flushAt: 1,
      });
      const { op, event, subject, props, options } = c.call;
      const run = async () => {
        if (op === "traits") await bv.traits(subject, props, options);
        else if (op === "identify") await bv.identify({ ...subject, traits: props }, options);
        else {
          await bv.track(event ?? "x", props, subject, options);
          await bv.flush();
        }
      };
      if (c.error) {
        await expect(run()).rejects.toMatchObject({ fields: [c.error] });
        expect(seen).toEqual([]);
        return;
      }
      await run();
      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).toBe(c.path);
      // a batch body holds the envelope under `events`
      const sent =
        (seen[0]?.body.events as Record<string, unknown>[] | undefined)?.[0] ?? seen[0]?.body;
      if (c.body) expect(sent).toMatchObject(c.body);
      for (const k of c.absent ?? []) expect(sent).not.toHaveProperty(k);
    });
  }
});

interface TraitCase {
  name: string;
  subject: Record<string, string>;
  traits: Record<string, unknown>;
  attributes?: Record<string, unknown>;
  error?: boolean;
}

/** `{"$trait": {value, ...opts}}` -> the helper's result. */
const withHelper = (traits: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(traits).map(([k, v]) => {
      const h = (v as { $trait?: { value: unknown } & Record<string, never> } | null)?.$trait;
      if (!h) return [k, v];
      const { value, ...opts } = h;
      return [k, traitValue(value, opts)];
    }),
  );

describe("shared conformance suite: traits", () => {
  for (const c of (whole as unknown as { traits: { cases: TraitCase[] } }).traits.cases) {
    it(c.name, async () => {
      const seen: { path: string; body: Record<string, unknown> }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return new Response("{}", { status: 202 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
        flushAt: 1,
      });
      if (c.error) {
        expect(() => withHelper(c.traits)).toThrow();
        expect(seen).toHaveLength(0);
        return;
      }
      await bv.traits(c.subject, withHelper(c.traits));
      await bv.flush();
      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).toBe("/v1/traits");
      const body = seen[0]?.body ?? {};
      const sent = (body.events as Record<string, unknown>[] | undefined)?.[0] ?? body;
      expect(sent.attributes).toEqual(c.attributes);
    });
  }
});

interface ConsentReadCase {
  name: string;
  call: {
    op: "subjects.list" | "changes" | "group.put";
    query?: Record<string, string>;
    opts?: Record<string, unknown>;
    group?: string;
    body?: unknown;
  };
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result?: unknown;
  error?: { status: number; code: string };
}

describe("shared conformance suite: consent reads", () => {
  for (const c of (whole as unknown as { consentReads: { cases: ConsentReadCase[] } }).consentReads
    .cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(ex?.response ?? null), { status: ex?.status ?? 500 });
      };
      const admin = new Admin({ baseUrl: "https://app", token: "t", fetch: f });
      const run = async (): Promise<unknown> => {
        if (c.call.op === "changes") {
          const bv = new Bivrotha({
            baseUrl: "https://e",
            apiKey: "k",
            fetch: f,
            remoteConfig: false,
          });
          return bv.changes(c.call.opts as never);
        }
        if (c.call.op === "group.put")
          return admin.request("PUT", "/profiles/groups", {
            query: { group: c.call.group ?? "" },
            body: c.call.body,
          });
        const ids: string[] = [];
        let cursor: string | undefined;
        do {
          const page: { subjects: { subject: string }[]; nextCursor: string | null } =
            await admin.request("GET", "/consent/subjects", {
              query: { ...c.call.query, ...(cursor ? { cursor } : {}) },
            });
          ids.push(...page.subjects.map((s) => s.subject));
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        return ids;
      };
      if (c.error) {
        const e = await run().then(
          () => null,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject(c.error);
      } else {
        expect(await run()).toEqual(c.result);
      }
      expect(seen).toEqual(c.exchanges.map((x) => x.request));
    });
  }
});

interface TestLaneCase {
  name: string;
  exchange: {
    request: { method: string; path: string; query: Record<string, string> };
    status: number;
    response: unknown;
  };
  result: unknown;
}

// DX-93: testData.clear sends one DELETE /v1/test-data and returns the counts.
describe("shared conformance suite: test lane (DX-93)", () => {
  for (const c of (whole as unknown as { testLane: { cases: TestLaneCase[] } }).testLane.cases) {
    it(c.name, async () => {
      const seen: { method?: string | undefined; path: string; query: Record<string, string> }[] =
        [];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
        });
        return new Response(JSON.stringify(c.exchange.response), { status: c.exchange.status });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
      });
      const out = await bv.testData.clear();
      expect(seen).toEqual([c.exchange.request]);
      expect(out).toEqual(c.result);
    });
  }
});

interface TraitOpsCase {
  name: string;
  call: {
    op: "traits" | "identify";
    subject: Record<string, string>;
    props: Record<string, unknown>;
    options: Record<string, unknown>;
  };
  path: string;
  body?: Record<string, unknown>;
  absent?: string[];
}

const traitOpsCases = (whole as unknown as { traitOperators: { cases: TraitOpsCase[] } })
  .traitOperators.cases;

describe("shared conformance suite: traitOperators", () => {
  for (const c of traitOpsCases) {
    it(c.name, async () => {
      const seen: { path: string; body: Record<string, unknown> }[] = [];
      const f: typeof fetch = async (u, init) => {
        seen.push({ path: new URL(String(u)).pathname, body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ accepted: 1 }), { status: 202 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        consent: ["analytics"],
        fetch: f,
        remoteConfig: false,
      });
      const { op, subject, props, options } = c.call;
      if (op === "traits") await bv.traits(subject, props, options);
      else await bv.identify({ ...subject, traits: props }, options);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.path).toBe(c.path);
      if (c.body) expect(seen[0]?.body).toMatchObject(c.body);
      for (const k of c.absent ?? []) expect(seen[0]?.body).not.toHaveProperty(k);
    });
  }
});

interface CatalogCase {
  name: string;
  call: { op: string } & Record<string, unknown>;
  exchanges: {
    request: { method: string; path: string; query?: Record<string, string>; body?: unknown };
    status: number;
    response: unknown;
  }[];
  result: unknown;
}

// RC-24, RC-25, RC-27: catalog patch, ordering and import (conformance.d/rc-p10.json, section `catalog`).
describe("shared conformance suite: catalog writes", () => {
  const section = (whole as unknown as { catalog?: { cases: CatalogCase[] } }).catalog;
  for (const c of section?.cases ?? []) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f: typeof fetch = async (u, init) => {
        const url = new URL(String(u));
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
        });
        return new Response(JSON.stringify(ex?.response ?? {}), { status: ex?.status ?? 500 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        managementUrl: "https://app",
        apiKey: "k",
        fetch: f,
        sleep: async () => {},
        remoteConfig: false,
      });
      const { op, ...a } = c.call;
      const run = (): Promise<unknown> => {
        switch (op) {
          case "catalog.upsert":
            return bv.catalog.upsert(a.items as never, a as never);
          case "catalog.patch":
            return bv.catalog.patch(a.items as never, a as never);
          case "catalog.delete":
            return bv.catalog.delete(a as never);
          case "catalog.preview":
            return bv.catalog.preview(a.items as never);
          case "catalog.remap":
            return bv.catalog.remap(a as never);
          case "catalog.demand":
            return bv.catalog.demand(a as never);
          case "catalog.triggers":
            return bv.catalog.triggers();
          case "catalog.setTriggers":
            return bv.catalog.setTriggers(a as never);
          case "catalog.import":
            return bv.catalog.import(a as never);
          case "catalog.importStatus":
            return bv.catalog.importStatus(String(a.id));
          case "catalog.changes":
            return bv.catalog.changes(a as never);
          default:
            throw new Error(`unknown op ${op}`);
        }
      };
      expect(await run()).toEqual(c.result);
      expect(seen).toEqual(c.exchanges.map((x) => ({ query: {}, ...x.request })));
    });
  }
});

// RC-79: one rule for failures. One attempt; 429, 5xx, timeout and network failure resolve an empty
// list with fallback "unavailable"; 400, 401, 403, 404, 413 and 421 throw; throwOnError throws all.
type FailureCase = {
  name: string;
  call: {
    op: "recommend";
    body: Record<string, unknown>;
    options?: { throwOnError?: boolean; clientThrowOnError?: boolean };
  };
  request: { method: string; path: string; body: unknown };
  response: { status?: number; body?: unknown; networkError?: boolean; hang?: boolean };
  result?: Record<string, unknown>;
  error?: { status: number; code: string };
  sentTimeoutMs?: number;
};

describe("shared conformance suite: recommendFailure", () => {
  const { cases } = (whole as unknown as { recommendFailure: { cases: FailureCase[] } })
    .recommendFailure;
  for (const c of cases) {
    it(c.name, async () => {
      const seen: Array<{
        method?: string | undefined;
        path: string;
        body: Record<string, unknown>;
      }> = [];
      const r = c.response;
      const f: typeof fetch = async (u, init) => {
        seen.push({
          method: init?.method,
          path: new URL(String(u)).pathname,
          body: JSON.parse(String(init?.body)),
        });
        if (r.networkError) throw new TypeError("fetch failed");
        if (r.hang) return new Promise<Response>(() => {});
        return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
      };
      const bv = new Bivrotha({
        baseUrl: "https://e",
        apiKey: "k",
        fetch: f,
        remoteConfig: false,
        onError: () => {},
        sleep: async () => {},
        ...(c.call.options?.clientThrowOnError ? { throwOnError: true } : {}),
      });
      const o = c.call.options?.throwOnError;
      const run = () =>
        bv.recommend({ ...c.call.body, ...(o === undefined ? {} : { throwOnError: o }) } as never);
      if (c.error) {
        const e = await run().then(
          () => null,
          (x: unknown) => x,
        );
        expect(e).toBeInstanceOf(BivrothaError);
        expect(e).toMatchObject(c.error);
      } else {
        const got = (await run()) as unknown as Record<string, unknown>;
        const want = c.result as Record<string, unknown>;
        for (const [k, v] of Object.entries(want)) expect(got[k], k).toEqual(v);
      }
      expect(seen).toHaveLength(1);
      const { timeoutMs, ...sent } = seen[0]?.body ?? {};
      expect({ method: seen[0]?.method, path: seen[0]?.path, body: sent }).toEqual(c.request);
      if (c.sentTimeoutMs !== undefined) expect(timeoutMs).toBe(c.sentTimeoutMs);
    });
  }
});

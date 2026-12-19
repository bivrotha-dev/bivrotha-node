#!/usr/bin/env node
// Generates src/admin.gen.ts, the typed management API client (NODE-9), from the app's OpenAPI
// document (GET /api/v1/openapi.json, built from app/src/server/openapi/fragments).
//   node scripts/gen-admin.mjs [--from <file|url>] [--check]
// --from defaults to $APP_URL/api/v1/openapi.json (APP_URL defaults to https://app.bivrotha.com).
// --check exits 1 when src/admin.gen.ts differs from what the document generates.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const METHODS = ["get", "post", "put", "patch", "delete"];
const key = (k) => (IDENT.test(k) ? k : JSON.stringify(k));
const doc = (s, indent) =>
  s?.description ? `${indent}/** ${String(s.description).replace(/\*\//g, "*\\/")} */\n` : "";

/** JSON Schema to a TypeScript type (the subset zod emits; mirrors app openapi/docs.ts tsOf). */
export function tsOf(s, indent = "") {
  if (!s || Object.keys(s).length === 0) return "unknown";
  // shortcut: local $defs refs (zod recursive types, e.g. the audience AST) are typed unknown; emit per-schema $defs if callers need them.
  if (typeof s.$ref === "string")
    return s.$ref.startsWith("#/$defs/") ? "unknown" : (s.$ref.split("/").pop() ?? "unknown");
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (Array.isArray(s.enum)) return s.enum.map((v) => JSON.stringify(v)).join(" | ");
  for (const k of ["anyOf", "oneOf"]) {
    if (Array.isArray(s[k])) return s[k].map((a) => tsOf(a, indent)).join(" | ");
  }
  if (Array.isArray(s.allOf)) return s.allOf.map((a) => tsOf(a, indent)).join(" & ");
  if (Array.isArray(s.type)) return s.type.map((t) => tsOf({ ...s, type: t }, indent)).join(" | ");
  switch (s.type) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      return `Array<${tsOf(s.items, indent)}>`;
    case "object": {
      const req = new Set(s.required ?? []);
      const inner = `${indent}  `;
      const lines = Object.entries(s.properties ?? {}).map(
        ([k, v]) => `${doc(v, inner)}${inner}${key(k)}${req.has(k) ? "" : "?"}: ${tsOf(v, inner)};`,
      );
      const ap = s.additionalProperties;
      if (ap && typeof ap === "object") lines.push(`${inner}[key: string]: ${tsOf(ap, inner)};`);
      else if (ap === true || (!lines.length && ap === undefined)) {
        lines.push(`${inner}[key: string]: unknown;`);
      }
      return `{\n${lines.join("\n")}\n${indent}}`;
    }
    default:
      return "unknown";
  }
}

const resolveParam = (spec, p) =>
  typeof p.$ref === "string" ? (spec.components?.parameters?.[p.$ref.split("/").pop()] ?? {}) : p;

function paramsType(all, indent) {
  // an operation may repeat a shared parameter (e.g. limit); the last declaration wins
  const list = [...new Map(all.map((p) => [p.name, p])).values()];
  if (!list.length) return "Record<string, never>";
  const inner = `${indent}  `;
  const lines = list.map(
    (p) =>
      `${doc(p, inner)}${inner}${key(p.name)}${p.required ? "" : "?"}: ${tsOf(p.schema, inner)};`,
  );
  return `{\n${lines.join("\n")}\n${indent}}`;
}

function responseType(op) {
  for (const [status, r] of Object.entries(op.responses ?? {})) {
    if (!/^2\d\d$/.test(status)) continue;
    if (status === "204") return "void";
    // DX-87: a list is typed as its envelope, the form every call of this client asks for
    const json = r?.content?.["application/vnd.bivrotha.list+json"] ?? r?.content?.["application/json"];
    if (json) return tsOf(json.schema, "    ");
    return r?.content ? "string" : "void";
  }
  return "unknown";
}

/** Every operation of the document: id, method, path, params, body and response types. */
export function operationsOf(spec) {
  const out = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of METHODS) {
      const op = item?.[method];
      // The Admin client is the management API only: an operation that names its own server is an
      // edge operation of the merged document (?include=edge) and has its own client (DX-83).
      if (!op?.operationId || op.servers) continue;
      const params = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p) =>
        resolveParam(spec, p),
      );
      const body = op.requestBody?.content?.["application/json"]?.schema;
      out.push({
        id: op.operationId,
        method: method.toUpperCase(),
        path: path.replace(/^\/api\/v1/, ""),
        summary: op.summary ?? "",
        path_: paramsType(
          params.filter((p) => p.in === "path"),
          "    ",
        ),
        query: paramsType(
          params.filter((p) => p.in === "query"),
          "    ",
        ),
        body: body ? tsOf(body, "    ") : "undefined",
        bodyRequired: !!op.requestBody?.required,
        response: responseType(op),
      });
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** The source of src/admin.gen.ts. */
export function renderAdmin(spec) {
  const ops = operationsOf(spec);
  const schemas = Object.entries(spec.components?.schemas ?? {}).map(
    ([name, s]) => `export type ${name} = ${tsOf(s)};\n`,
  );
  const table = ops.map(
    (o) => `  ${key(o.id)}: [${JSON.stringify(o.method)}, ${JSON.stringify(o.path)}],`,
  );
  const types = ops.map((o) =>
    [
      `  /** ${o.method} ${o.path}${o.summary ? `: ${o.summary.replace(/\*\//g, "*\\/")}` : ""} */`,
      `  ${key(o.id)}: {`,
      `    path: ${o.path_};`,
      `    query: ${o.query};`,
      `    body${o.bodyRequired ? "" : "?"}: ${o.body};`,
      `    response: ${o.response};`,
      "  };",
    ].join("\n"),
  );
  return [
    `// GENERATED by scripts/gen-admin.mjs from ${spec.info?.title ?? "openapi"}`,
    `// version ${spec.info?.version ?? "?"}.`,
    "// Do not edit: run `node scripts/gen-admin.mjs --from <openapi.json>`.",
    "",
    ...schemas,
    "/** Method and path (relative to /api/v1) of every management operation, by operationId. */",
    "export const ADMIN_OPERATIONS = {",
    ...table,
    "} as const;",
    "",
    "export type AdminOperationId = keyof typeof ADMIN_OPERATIONS;",
    "",
    "/** Path parameters, query, body and response of every operation. */",
    "export interface AdminOperations {",
    ...types,
    "}",
    "",
    'type Args<K extends AdminOperationId> = (AdminOperations[K]["path"] extends Record<',
    "  string,",
    "  never",
    ">",
    "  ? { path?: undefined }",
    '  : { path: AdminOperations[K]["path"] }) & {',
    '  query?: AdminOperations[K]["query"];',
    '  body?: AdminOperations[K]["body"];',
    "};",
    "",
    "/** What a write would do (`dryRun: true`): its response, field diff, requirements, audit events. */",
    "export interface DryRun<T> {",
    "  dryRun: true;",
    "  /** The status the real call would answer. */",
    "  status: number;",
    "  resource: T | null;",
    "  diff: Array<{ path: string; before: unknown; after: unknown }> | null;",
    "  requires: {",
    "    permission: string | null;",
    "    feature: string | null;",
    "    requiredPlan: string | null;",
    "    planOk: boolean;",
    "    approval: { kind: string; name: string; satisfied: boolean } | null;",
    '    confirmEnvironment: "prod" | null;',
    "  };",
    "  events: string[];",
    "}",
    "",
    "/** Anything with Admin.request (the hand-written client in admin.ts). */",
    "export interface AdminTransport {",
    "  request<T>(",
    "    method: string,",
    "    path: string,",
    "    o: { query?: Record<string, string | number | undefined>; body?: unknown; op?: string; dryRun: true },",
    "  ): Promise<DryRun<T>>;",
    "  request<T>(",
    "    method: string,",
    "    path: string,",
    "    o?: { query?: Record<string, string | number | undefined>; body?: unknown; op?: string },",
    "  ): Promise<T>;",
    "}",
    "",
    "/** Calls any management operation by operationId, typed from the OpenAPI document. */",
    "export function callAdmin<K extends AdminOperationId>(",
    "  admin: AdminTransport,",
    "  id: K,",
    "  args: Args<K> & { dryRun: true },",
    '): Promise<DryRun<AdminOperations[K]["response"]>>;',
    "export function callAdmin<K extends AdminOperationId>(",
    "  admin: AdminTransport,",
    "  id: K,",
    "  args: Args<K>,",
    '): Promise<AdminOperations[K]["response"]>;',
    "export function callAdmin<K extends AdminOperationId>(",
    "  admin: AdminTransport,",
    "  id: K,",
    "  args: Args<K> & { dryRun?: boolean },",
    '): Promise<unknown> {',
    "  const [method, template] = ADMIN_OPERATIONS[id];",
    "  const params = (args.path ?? {}) as Record<string, string | number>;",
    "  const path = template.replace(/\\{(\\w+)\\}/g, (_, k: string) => {",
    "    if (params[k] === undefined) throw new Error(`${id}: path parameter ${k} required`);",
    "    return encodeURIComponent(String(params[k]));",
    "  });",
    "  const o = {",
    "    ...(args.query ? { query: args.query as Record<string, string | number | undefined> } : {}),",
    "    ...(args.body !== undefined ? { body: args.body } : {}),",
    "    op: id,",
    "  };",
    "  return args.dryRun",
    "    ? admin.request(method, path, { ...o, dryRun: true })",
    "    : admin.request(method, path, o);",
    "}",
    "",
    "let adminOpTable: [AdminOperationId, string, RegExp][] | undefined;",
    "/** The operationId of a management request (method and path relative to /api/v1); undefined when none matches. */",
    "export function adminOpOf(method: string, path: string): AdminOperationId | undefined {",
    "  const p = path.split(\"?\")[0] ?? path;",
    "  adminOpTable ??= (Object.entries(ADMIN_OPERATIONS) as [AdminOperationId, readonly [string, string]][])",
    "    // a literal path before a templated one that could also match it",
    "    .sort((a, b) => a[1][1].split(\"{\").length - b[1][1].split(\"{\").length)",
    "    .map(([id, [m, t]]): [AdminOperationId, string, RegExp] => [",
    "      id,",
    "      m,",
    "      new RegExp(`^${t.replace(/[.*+?^$()|[\\]\\\\]/g, \"\\\\$&\").replace(/\\{\\w+\\}/g, \"[^/]+\")}$`),",
    "    ]);",
    "  const verb = method.toUpperCase();",
    "  return adminOpTable.find(([, m, re]) => m === verb && re.test(p))?.[0];",
    "}",
    "",
  ].join("\n");
}

async function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--from");
  const app = (process.env.APP_URL ?? "https://app.bivrotha.com").replace(/\/$/, "");
  const from = at >= 0 ? argv[at + 1] : `${app}/api/v1/openapi.json`;
  const text = /^https?:\/\//.test(from)
    ? await fetch(from).then((r) => {
        if (!r.ok) throw new Error(`${from}: HTTP ${r.status}`);
        return r.text();
      })
    : readFileSync(from, "utf8");
  const out = fileURLToPath(new URL("../src/admin.gen.ts", import.meta.url));
  const src = renderAdmin(JSON.parse(text));
  if (argv.includes("--check")) {
    let cur = "";
    try {
      cur = readFileSync(out, "utf8");
    } catch {}
    if (cur !== src) {
      console.error("src/admin.gen.ts is stale: run node scripts/gen-admin.mjs");
      process.exit(1);
    }
    return;
  }
  writeFileSync(out, src);
  console.log(`wrote ${out}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();

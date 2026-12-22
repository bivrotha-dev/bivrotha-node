#!/usr/bin/env node
// Generates src/admin.gen.ts, the typed management API client (NODE-9), from the app's OpenAPI
// document (GET /api/v1/openapi.json, built from app/src/server/openapi/fragments).
//   node scripts/gen-admin.mjs [--from <file|url>] [--check]
// --from defaults to $APP_URL/api/v1/openapi.json (APP_URL defaults to https://app.bivrotha.com).
// --check exits 1 when a generated file differs from what the document generates, or when the
// document renames a method the lock file scripts/admin-names.json has pinned (DX-42).
//
// Four files come out of one document:
//   src/admin.gen.ts                 the typed client: callAdmin (by operationId) and adminApi
//                                    (admin.api.<group>.<method>)
//   scripts/admin-names.json         the lock: operationId -> "group.method" (see reconcile)
//   README.md                        the group -> methods table between the admin-api markers
//   ../cli/src/api-names.generated.ts  the names `bivrotha api <group.method>` accepts
// The names are read from `x-sdk-name` on every operation (derived once, server side, by sdkNames()
// in app/src/server/openapi/docs.ts); there is no second derivation here.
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
    const json =
      r?.content?.["application/vnd.bivrotha.list+json"] ?? r?.content?.["application/json"];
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
        name: typeof op["x-sdk-name"] === "string" ? op["x-sdk-name"] : undefined,
      });
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The SDK name of an operation (`x-sdk-name`, e.g. `sources.stats`) as its group and method. An
 * operation without one comes from an older document: regenerate the document, do not guess.
 */
export function nameOf(op) {
  const name = op["x-sdk-name"] ?? op.name;
  const parts = typeof name === "string" ? name.split(".") : [];
  if (parts.length !== 2 || !parts.every((p) => IDENT.test(p)))
    throw new Error(
      `${op.operationId ?? op.id}: x-sdk-name must be <group>.<method>, got ${JSON.stringify(name)}`,
    );
  return { name, group: parts[0], method: parts[1] };
}

const ALIASES = "$aliases";
const sortedObject = (o) =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/**
 * Checks the document's names against the lock (DX-42). The lock owns the name of every operation
 * it lists: a path that is tidied cannot rename a method a script already calls. Returns the lock
 * with the operations it did not know added (`lock`), what is wrong (`problems`: a name that
 * changed, two operations on one name, an alias that is also a method), and the old names kept as
 * deprecated aliases (`aliases`: group.method -> operationId).
 *
 * To rename on purpose: set the new name in the lock and list the old one under "$aliases":
 * { "<operationId>": ["old.name"] }; the old name then stays callable and is marked @deprecated.
 */
export function reconcile(ops, lock = {}) {
  const { [ALIASES]: kept = {}, ...pinned } = lock;
  const next = { ...pinned };
  const problems = [];
  const final = new Map(); // group.method -> operationId
  for (const o of ops) {
    if (!o.name) {
      problems.push(
        `${o.id}: the document gives it no x-sdk-name; regenerate the OpenAPI document`,
      );
      continue;
    }
    nameOf(o);
    if (!(o.id in next)) next[o.id] = o.name;
    else if (next[o.id] !== o.name)
      problems.push(
        `${o.id}: pinned as ${next[o.id]} in scripts/admin-names.json, but the document now names it ${o.name}. ` +
          `Restore its path or operationId, or rename on purpose: set "${o.id}": "${o.name}" in the lock and list "${next[o.id]}" under "${ALIASES}".`,
      );
    const name = next[o.id];
    if (final.has(name)) problems.push(`${name} names both ${final.get(name)} and ${o.id}`);
    else final.set(name, o.id);
  }
  const aliases = new Map();
  for (const o of ops)
    for (const old of kept[o.id] ?? []) {
      if (final.has(old))
        problems.push(
          `${old} is listed as an alias of ${o.id} but is the name of ${final.get(old)}`,
        );
      else aliases.set(old, o.id);
    }
  const out = sortedObject(next);
  if (Object.keys(kept).length) out[ALIASES] = sortedObject(kept);
  return { lock: out, problems, names: final, aliases };
}

/** The lock file text. */
export const lockText = (lock) => `${JSON.stringify(lock, null, 2)}\n`;

/** The `admin.api` part of src/admin.gen.ts: the name table, the typed shape and adminApi(). */
export function renderApi(ops, names, aliases) {
  const byId = new Map(ops.map((o) => [o.id, o]));
  const groups = new Map();
  const add = (name, id, deprecatedFor) => {
    const [group, method] = name.split(".");
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({ method, id, deprecatedFor });
  };
  for (const [name, id] of names) add(name, id);
  for (const [name, id] of aliases) add(name, id, [...names].find(([, i]) => i === id)?.[0]);
  const table = [...names, ...aliases].sort(([a], [b]) => (a < b ? -1 : 1));
  const lines = [
    "/** Group.method name of every management operation, to its operationId (the `admin.api` surface). */",
    "export const ADMIN_API_NAMES = {",
    ...table.map(([name, id]) => `  ${key(name)}: ${JSON.stringify(id)},`),
    "} as const;",
    "",
    "type AdminCall<K extends AdminOperationId> = {",
    '  (args: Args<K> & { dryRun: true }): Promise<DryRun<AdminOperations[K]["response"]>>;',
    '  (...args: AdminOperations[K]["path"] extends Record<string, never> ? [args?: Args<K>] : [args: Args<K>]): Promise<',
    '    AdminOperations[K]["response"]',
    "  >;",
    "};",
    "",
    "/** Every management operation as `admin.api.<group>.<method>(args)`, typed from the OpenAPI document. */",
    "export interface AdminApi {",
  ];
  for (const [group, list] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    lines.push(`  ${key(group)}: {`);
    for (const { method, id, deprecatedFor } of list.sort((a, b) =>
      a.method < b.method ? -1 : 1,
    )) {
      const o = byId.get(id);
      const sum = `${o.method} ${o.path}${o.summary ? `: ${o.summary.replace(/\*\//g, "*\\/")}` : ""}`;
      lines.push(
        `    /**`,
        `     * ${sum}`,
        ...(deprecatedFor ? [`     * @deprecated Renamed: use ${deprecatedFor}.`] : []),
        `     * operationId: ${id}`,
        `     */`,
        `    ${key(method)}: AdminCall<${JSON.stringify(id)}>;`,
      );
    }
    lines.push("  };");
  }
  lines.push(
    "}",
    "",
    "let adminApiGroups: Set<string> | undefined;",
    "/**",
    " * `admin.api`: the whole management API by group and method. A group is built the first time it",
    " * is read, so only the name table above is paid for. `callAdmin` and `ADMIN_OPERATIONS` stay.",
    " */",
    "export function adminApi(t: AdminTransport): AdminApi {",
    "  const api: Record<string, unknown> = {};",
    "  const call = callAdmin as unknown as (t: AdminTransport, id: AdminOperationId, args: unknown) => Promise<unknown>;",
    "  adminApiGroups ??= new Set(Object.keys(ADMIN_API_NAMES).map((n) => n.slice(0, n.indexOf('.'))));",
    "  for (const group of adminApiGroups) {",
    "    Object.defineProperty(api, group, {",
    "      enumerable: true,",
    "      configurable: true,",
    "      get() {",
    "        const built = Object.fromEntries(",
    "          (Object.entries(ADMIN_API_NAMES) as [string, AdminOperationId][])",
    `            .filter(([name]) => name.startsWith(\`\${group}.\`))`,
    "            .map(([name, id]) => [name.slice(group.length + 1), (args: unknown = {}) => call(t, id, args)]),",
    "        );",
    "        Object.defineProperty(api, group, { value: built, enumerable: true });",
    "        return built;",
    "      },",
    "    });",
    "  }",
    "  return api as unknown as AdminApi;",
    "}",
    "",
  );
  return lines;
}

/** The source of src/admin.gen.ts. `lock` is the parsed scripts/admin-names.json. */
export function renderAdmin(spec, lock = {}) {
  const ops = operationsOf(spec);
  const rec = reconcile(ops, lock);
  if (rec.problems.length) throw new Error(rec.problems.join("\n"));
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
    "): Promise<unknown> {",
    "  const [method, template] = ADMIN_OPERATIONS[id];",
    "  const params = (args.path ?? {}) as Record<string, string | number>;",
    "  const path = template.replace(/\\{(\\w+)\\}/g, (_, k: string) => {",
    `    if (params[k] === undefined) throw new Error(\`\${id}: path parameter \${k} required\`);`,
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
    ...renderApi(ops, rec.names, rec.aliases),
    "let adminOpTable: [AdminOperationId, string, RegExp][] | undefined;",
    "/** The operationId of a management request (method and path relative to /api/v1); undefined when none matches. */",
    "export function adminOpOf(method: string, path: string): AdminOperationId | undefined {",
    '  const p = path.split("?")[0] ?? path;',
    "  adminOpTable ??= (Object.entries(ADMIN_OPERATIONS) as [AdminOperationId, readonly [string, string]][])",
    "    // a literal path before a templated one that could also match it",
    '    .sort((a, b) => a[1][1].split("{").length - b[1][1].split("{").length)',
    "    .map(([id, [m, t]]): [AdminOperationId, string, RegExp] => [",
    "      id,",
    "      m,",
    `      new RegExp(\`^\${t.replace(/[.*+?^$()|[\\]\\\\]/g, "\\\\$&").replace(/\\{\\w+\\}/g, "[^/]+")}$\`),`,
    "    ]);",
    "  const verb = method.toUpperCase();",
    "  return adminOpTable.find(([, m, re]) => m === verb && re.test(p))?.[0];",
    "}",
    "",
  ].join("\n");
}

const README_START = "<!-- admin-api:start (generated by scripts/gen-admin.mjs) -->";
const README_END = "<!-- admin-api:end -->";

/** The README block: every group and its methods, from the names the lock pins. */
export function renderReadmeTable(names, aliases = new Map()) {
  const groups = new Map();
  for (const name of [...names.keys()].sort()) {
    const [group, method] = name.split(".");
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(method);
  }
  return [
    README_START,
    "",
    "| `admin.api.` group | Methods |",
    "|---|---|",
    ...[...groups].map(([g, m]) => `| \`${g}\` | ${m.map((x) => `\`${x}\``).join(", ")} |`),
    ...(aliases.size
      ? [
          "",
          `Deprecated names still callable: ${[...aliases.keys()].map((n) => `\`${n}\``).join(", ")}.`,
        ]
      : []),
    "",
    README_END,
  ].join("\n");
}

/** `readme` with the block between the markers replaced. */
export function withReadmeTable(readme, block) {
  const a = readme.indexOf(README_START);
  const b = readme.indexOf(README_END);
  if (a < 0 || b < a) throw new Error("README.md has no admin-api markers");
  return `${readme.slice(0, a)}${block}${readme.slice(b + README_END.length)}`;
}

/** src/api-names.generated.ts of the CLI: `bivrotha api <name>` takes a group.method or an operationId. */
export function renderCliNames(ops, names, aliases) {
  const byId = new Map(ops.map((o) => [o.id, o]));
  const rows = [...names, ...aliases].map(([name, id]) => [name, byId.get(id)]);
  for (const o of ops) rows.push([o.id, o]);
  return [
    "// GENERATED by sdk/node/scripts/gen-admin.mjs from the management OpenAPI document. Do not edit.",
    "/** `group.method` names (and operationIds) of the management API: the method and path (relative to /api/v1). */",
    "export const API_NAMES: Record<string, readonly [string, string]> = {",
    ...rows
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([n, o]) => {
        const m = JSON.stringify(o.method);
        const p = JSON.stringify(o.path);
        const one = `  ${key(n)}: [${m}, ${p}],`;
        // wrapped at 100 columns as the formatter would, so the generated file passes `biome ci`
        return one.length <= 100 ? one : `  ${key(n)}: [\n    ${m},\n    ${p},\n  ],`;
      }),
    "};",
    "",
  ].join("\n");
}

/** Everything the generator writes, as texts: { admin, lock, readme, cli }. Throws on a renamed method. */
export function renderAll(spec, { lock = {}, readme = "" } = {}) {
  const ops = operationsOf(spec);
  const rec = reconcile(ops, lock);
  if (rec.problems.length) throw new Error(rec.problems.join("\n"));
  return {
    admin: renderAdmin(spec, rec.lock),
    lock: lockText(rec.lock),
    readme: readme ? withReadmeTable(readme, renderReadmeTable(rec.names, rec.aliases)) : "",
    cli: renderCliNames(ops, rec.names, rec.aliases),
  };
}

const FILES = {
  admin: new URL("../src/admin.gen.ts", import.meta.url),
  lock: new URL("./admin-names.json", import.meta.url),
  readme: new URL("../README.md", import.meta.url),
  cli: new URL("../../cli/src/api-names.generated.ts", import.meta.url),
};
const readOr = (f, d = "") => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return d;
  }
};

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
  let out;
  try {
    out = renderAll(JSON.parse(text), {
      lock: JSON.parse(readOr(FILES.lock, "{}")),
      readme: readOr(FILES.readme),
    });
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
  const stale = Object.keys(FILES).filter((k) => out[k] && readOr(FILES[k]) !== out[k]);
  if (argv.includes("--check")) {
    if (stale.length) {
      console.error(
        `${stale.map((k) => fileURLToPath(FILES[k])).join(", ")} stale: run node scripts/gen-admin.mjs`,
      );
      process.exit(1);
    }
    return;
  }
  for (const k of stale) writeFileSync(FILES[k], out[k]);
  console.log(
    stale.length ? `wrote ${stale.map((k) => fileURLToPath(FILES[k])).join(", ")}` : "up to date",
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();

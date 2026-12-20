// Runs under vitest with the rest of the package (`npm test`).
import { describe, expect, it } from "vitest";
import {
  nameOf,
  operationsOf,
  reconcile,
  renderAdmin,
  renderAll,
  renderCliNames,
  renderReadmeTable,
  tsOf,
  withReadmeTable,
} from "./gen-admin.mjs";

const spec = {
  info: { title: "Bivrotha management API", version: "2026-12-17" },
  paths: {
    "/properties/{id}": {
      get: {
        operationId: "getPropertiesId",
        "x-sdk-name": "properties.get",
        summary: "One property",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { $ref: "#/components/parameters/orgId" },
        ],
        responses: {
          200: { content: { "application/json": { schema: { $ref: "#/components/schemas/P" } } } },
        },
      },
      delete: {
        operationId: "deletePropertiesId",
        "x-sdk-name": "properties.delete",
        responses: { 204: { description: "gone" } },
      },
    },
    "/flags": {
      put: {
        operationId: "putFlags",
        "x-sdk-name": "flags.update",
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/F" } } },
        },
        responses: { 200: { content: { "application/json": { schema: { type: "object" } } } } },
      },
    },
  },
  components: {
    parameters: { orgId: { name: "orgId", in: "query", schema: { type: "string" } } },
    schemas: {
      P: {
        type: "object",
        required: ["id"],
        properties: { id: { type: "string" }, env: { enum: ["dev", "prod"] } },
      },
      F: { type: "object", properties: { key: { type: "string" } }, additionalProperties: false },
    },
  },
};

describe("gen-admin", () => {
  it("maps JSON Schema to TypeScript", () => {
    expect(tsOf({ type: ["string", "null"] })).toBe("string | null");
    expect(tsOf({ type: "array", items: { $ref: "#/components/schemas/P" } })).toBe("Array<P>");
    expect(tsOf({ type: "object", required: ["a"], properties: { a: { type: "integer" } } })).toBe(
      "{\n  a: number;\n}",
    );
  });

  it("reads every operation with path, query, body and response types", () => {
    const ops = operationsOf(spec);
    expect(ops.map((o) => [o.id, o.method, o.path])).toEqual([
      ["deletePropertiesId", "DELETE", "/properties/{id}"],
      ["getPropertiesId", "GET", "/properties/{id}"],
      ["putFlags", "PUT", "/flags"],
    ]);
    const get = ops[1];
    expect(get?.path_).toContain("id: string;");
    expect(get?.query).toContain("orgId?: string;");
    expect(get?.response).toBe("P");
    expect(ops[0]?.response).toBe("void");
    expect(ops[2]?.body).toBe("F");
    expect(ops[2]?.bodyRequired).toBe(true);
  });

  it("renders schema types, the operation table and callAdmin", () => {
    const src = renderAdmin(spec);
    expect(src).toContain("export type P = {");
    expect(src).toContain('  getPropertiesId: ["GET", "/properties/{id}"],');
    expect(src).toContain("export function callAdmin<K extends AdminOperationId>(");
    expect(src).toContain("    response: P;");
  });

  it("types a list as its envelope (DX-87)", () => {
    const list = {
      paths: {
        "/flags": {
          get: {
            operationId: "getFlags",
            responses: {
              200: {
                content: {
                  "application/json": { schema: { type: "array", items: { type: "string" } } },
                  "application/vnd.bivrotha.list+json": {
                    schema: {
                      type: "object",
                      required: ["items", "total", "nextCursor"],
                      properties: {
                        items: { type: "array", items: { type: "string" } },
                        total: { type: ["integer", "null"] },
                        nextCursor: { type: ["string", "null"] },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const [op] = operationsOf(list);
    expect(op?.response).toContain("items: Array<string>;");
    expect(op?.response).toContain("total: number | null;");
    expect(op?.response).toContain("nextCursor: string | null;");
  });

  it("renders admin.api from x-sdk-name: the name table, the typed shape and adminApi()", () => {
    const src = renderAdmin(spec);
    expect(src).toContain('  "properties.get": "getPropertiesId",');
    expect(src).toContain('    get: AdminCall<"getPropertiesId">;');
    expect(src).toContain("export function adminApi(t: AdminTransport): AdminApi {");
    expect(src).toContain("operationId: putFlags");
  });
});

describe("names (DX-42)", () => {
  const ops = (names) =>
    names.map(([id, name]) => ({ id, method: "GET", path: `/${id}`, summary: "", name }));

  it("nameOf reads x-sdk-name as group and method, and refuses anything else", () => {
    expect(nameOf({ "x-sdk-name": "sources.stats" })).toEqual({
      name: "sources.stats",
      group: "sources",
      method: "stats",
    });
    expect(() => nameOf({ operationId: "getX" })).toThrow(/x-sdk-name must be/);
    expect(() => nameOf({ operationId: "getX", "x-sdk-name": "a.b.c" })).toThrow(
      /x-sdk-name must be/,
    );
  });

  it("adds an operation the lock does not know and keeps the pinned names", () => {
    const r = reconcile(
      ops([
        ["a", "keys.list"],
        ["b", "keys.get"],
      ]),
      { a: "keys.list" },
    );
    expect(r.problems).toEqual([]);
    expect(r.lock).toEqual({ a: "keys.list", b: "keys.get" });
  });

  it("a derived name that differs from the pinned one is a problem naming both", () => {
    const r = reconcile(ops([["a", "keys.fetch"]]), { a: "keys.list" });
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0]).toContain("pinned as keys.list");
    expect(r.problems[0]).toContain("now names it keys.fetch");
  });

  it("a rename made on purpose keeps the old name as a deprecated alias", () => {
    const lock = { a: "keys.fetch", $aliases: { a: ["keys.list"] } };
    const r = reconcile(ops([["a", "keys.fetch"]]), lock);
    expect(r.problems).toEqual([]);
    expect([...r.aliases]).toEqual([["keys.list", "a"]]);
    const src = renderAdmin(
      {
        paths: { "/a": { get: { operationId: "a", "x-sdk-name": "keys.fetch", responses: {} } } },
      },
      lock,
    );
    expect(src).toContain('  "keys.list": "a",');
    expect(src).toContain("@deprecated Renamed: use keys.fetch.");
  });

  it("two operations on one name, or an alias that is a method, are problems", () => {
    expect(
      reconcile(
        ops([
          ["a", "keys.list"],
          ["b", "keys.list"],
        ]),
      ).problems[0],
    ).toContain("keys.list names both");
    const lock = { a: "keys.list", b: "keys.get", $aliases: { a: ["keys.get"] } };
    expect(
      reconcile(
        ops([
          ["a", "keys.list"],
          ["b", "keys.get"],
        ]),
        lock,
      ).problems[0],
    ).toContain("is listed as an alias");
  });

  it("an operation with no x-sdk-name is reported, not guessed", () => {
    expect(reconcile([{ id: "a", method: "GET", path: "/a", summary: "" }]).problems[0]).toContain(
      "no x-sdk-name",
    );
  });

  it("every operationId of the document maps to exactly one group.method", () => {
    const { lock } = reconcile(operationsOf(spec));
    expect(lock).toEqual({
      deletePropertiesId: "properties.delete",
      getPropertiesId: "properties.get",
      putFlags: "flags.update",
    });
    expect(new Set(Object.values(lock)).size).toBe(Object.keys(lock).length);
  });

  it("writes the README table between the markers and the CLI name table", () => {
    const { names, aliases } = reconcile(operationsOf(spec));
    const block = renderReadmeTable(names, aliases);
    expect(block).toContain("| `properties` | `delete`, `get` |");
    const readme = withReadmeTable(
      "a\n<!-- admin-api:start (generated by scripts/gen-admin.mjs) -->\nold\n<!-- admin-api:end -->\nb",
      block,
    );
    expect(readme.startsWith("a\n")).toBe(true);
    expect(readme.endsWith("\nb")).toBe(true);
    expect(readme).not.toContain("old");
    expect(() => withReadmeTable("no markers", block)).toThrow(/markers/);
    const cli = renderCliNames(operationsOf(spec), names, aliases);
    expect(cli).toContain('"properties.get": ["GET", "/properties/{id}"],');
    expect(cli).toContain('  getPropertiesId: ["GET", "/properties/{id}"],');
  });

  it("renderAll throws, naming both names, when the document renames a pinned method", () => {
    expect(() => renderAll(spec, { lock: { getPropertiesId: "properties.read" } })).toThrow(
      /properties\.read.*properties\.get/s,
    );
  });
});

// Runs under vitest with the rest of the package (`npm test`).
import { describe, expect, it } from "vitest";
import { operationsOf, renderAdmin, tsOf } from "./gen-admin.mjs";

const spec = {
  info: { title: "Bivrotha management API", version: "2026-12-17" },
  paths: {
    "/properties/{id}": {
      get: {
        operationId: "getPropertiesId",
        summary: "One property",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
          { $ref: "#/components/parameters/orgId" },
        ],
        responses: {
          200: { content: { "application/json": { schema: { $ref: "#/components/schemas/P" } } } },
        },
      },
      delete: { operationId: "deletePropertiesId", responses: { 204: { description: "gone" } } },
    },
    "/flags": {
      put: {
        operationId: "putFlags",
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
});

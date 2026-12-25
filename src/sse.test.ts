import { describe, expect, it } from "vitest";
import { SSEParser } from "./sse.js";

describe("SSEParser", () => {
  it("handles split chunks, comments, CRLF and multi-line data", () => {
    const p = new SSEParser();
    expect(p.push("retry: 5000\n\n: ping\n\nevent: cha")).toEqual([]);
    expect(p.push('nge\r\nid: "e2"\r\ndata: {"a":\ndata: 1}\r\n\r\n')).toEqual([
      { event: "change", id: '"e2"', data: '{"a":\n1}' },
    ]);
  });
});

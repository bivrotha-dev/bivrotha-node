import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Runs on a built package (`pnpm build && pnpm test`): without dist/ there is nothing to check.
const root = fileURLToPath(new URL("..", import.meta.url).href);
const built = existsSync(resolve(root, "dist"));

/** Every file path an `exports` entry points at, whatever the condition. */
function targets(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (v && typeof v === "object") return Object.values(v).flatMap(targets);
  return [];
}

describe.skipIf(!built)("packaging", () => {
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const js = [...new Set(targets(pkg.exports))].filter(
    (t) => t.endsWith(".js") && t.includes("dist/"),
  );

  it("lists the built files in exports", () => {
    expect(js.length).toBeGreaterThan(0);
    for (const t of js) expect(existsSync(resolve(root, t)), t).toBe(true);
  });

  it("ships a source map next to every exported .js file", () => {
    for (const t of js) expect(existsSync(resolve(root, `${t}.map`)), `${t}.map`).toBe(true);
  });
});

// Runs smoke.js inside workerd (Miniflare) and the edge-runtime VM, from the built dist/.
// Needs devDependencies esbuild, miniflare and @edge-runtime/vm (CI installs the latter two).
//   node test/isolate-smoke.mjs workerd|edge
import { build } from "esbuild";

const target = process.argv[2];
const bundle = async (contents, format) =>
  (
    await build({
      stdin: { contents, resolveDir: new URL(".", import.meta.url).pathname, loader: "js" },
      bundle: true,
      format,
      platform: "neutral",
      // as a Workers bundler leaves them: the SDK reaches node: modules only inside the calls that need them
      external: ["node:*"],
      write: false,
    })
  ).outputFiles[0].text;
const entry = 'import * as sdk from "../dist/index.js"; import { smoke } from "./smoke.js";';

if (target === "workerd") {
  const { Miniflare } = await import("miniflare");
  const script = await bundle(
    `${entry} export default { async fetch() { try { return new Response(await smoke(sdk)); }
      catch (e) { return new Response(String(e?.stack ?? e), { status: 500 }); } } };`,
    "esm",
  );
  // a module with a path: the bundle keeps the SDK's lazy `import("node:crypto")`, which a string script refuses
  const mf = new Miniflare({
    modules: [{ type: "ESModule", path: "worker.mjs", contents: script }],
    compatibilityDate: "2024-09-23",
  });
  const res = await mf.dispatchFetch("https://smoke.test/");
  const text = await res.text();
  await mf.dispose();
  if (res.status !== 200) throw new Error(`workerd: ${text}`);
  console.log(`workerd: ${text}`);
} else if (target === "edge") {
  const { EdgeVM } = await import("@edge-runtime/vm");
  const vm = new EdgeVM();
  vm.evaluate(await bundle(`${entry} globalThis.__smoke = smoke(sdk);`, "iife"));
  console.log(`edge-runtime: ${await vm.evaluate("globalThis.__smoke")}`);
} else {
  throw new Error("usage: isolate-smoke.mjs workerd|edge");
}

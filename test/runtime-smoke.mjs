// node test/runtime-smoke.mjs | bun test/runtime-smoke.mjs | deno run test/runtime-smoke.mjs
import * as sdk from "../dist/index.js";
import { smoke } from "./smoke.js";

console.log(await smoke(sdk));

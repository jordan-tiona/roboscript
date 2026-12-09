// Bundles the engine and runtime from source for Node scripts, so they always run current code.
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const esbuild = createRequire(join(root, "packages/client/package.json"))("esbuild-wasm");

export async function loadEngine() {
  const out = mkdtempSync(join(tmpdir(), "roboscript-"));
  await esbuild.build({
    stdin: {
      contents: [
        `export * from "@roboscript/engine";`,
        `export * from "@roboscript/runtime";`,
        `export { MAPS } from "./packages/client/src/maps/index.ts";`,
      ].join("\n"),
      resolveDir: root,
      loader: "ts",
    },
    alias: {
      "@roboscript/engine": "./packages/engine/src/index.ts",
      "@roboscript/runtime": "./packages/runtime/src/index.ts",
    },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: join(out, "lib.mjs"),
    logLevel: "error",
  });
  return import(pathToFileURL(join(out, "lib.mjs")).href);
}

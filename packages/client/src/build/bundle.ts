import * as esbuild from "esbuild-wasm";
import wasmURL from "esbuild-wasm/esbuild.wasm?url";
import { dirname, normalizePath, type Path } from "../workspace/store";
import { SourceMap } from "./sourcemap";

let ready: Promise<void> | null = null;
function init(): Promise<void> {
  ready ??= esbuild.initialize({ wasmURL, worker: true });
  return ready;
}

/** `map` maps the bundle back to the workspace files, for runtime error stacks. */
export type BuildResult = { ok: true; code: string; map: SourceMap } | { ok: false; errors: string[] };

const EXTENSIONS = ["", ".ts", ".js", "/index.ts", "/index.js"];

/** Resolve a relative import against the importing file, trying TS-style extensions. */
function resolveImport(files: ReadonlyMap<Path, string>, importer: Path, spec: string): Path | null {
  const parts = dirname(importer).split("/").filter(Boolean);
  for (const seg of spec.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  const base = normalizePath(parts.join("/"));
  const stems = base.endsWith(".js") ? [base, base.slice(0, -3)] : [base]; // "./x.js" may mean x.ts
  for (const stem of stems) {
    for (const ext of EXTENSIONS) if (files.has(stem + ext)) return stem + ext;
  }
  return null;
}

/**
 * Bundle a bot from its entry file into one script (design §7). The output is an IIFE that
 * assigns the module's exports to `__bot`; `import … from "roboscript"` is bound to the
 * runtime the worker provides. Only relative imports and "roboscript" are allowed.
 */
export async function bundleBot(entry: Path, files: ReadonlyMap<Path, string>): Promise<BuildResult> {
  await init();
  const plugin: esbuild.Plugin = {
    name: "workspace",
    setup(build) {
      build.onResolve({ filter: /^roboscript$/ }, () => ({ path: "roboscript", namespace: "roboscript" }));
      build.onLoad({ filter: /.*/, namespace: "roboscript" }, () => ({
        contents: "module.exports = __roboscript;",
        loader: "js",
      }));
      build.onResolve({ filter: /.*/ }, (args) => {
        if (args.kind === "entry-point") return { path: args.path, namespace: "ws" };
        if (!args.path.startsWith(".")) {
          return { errors: [{ text: `Can't import "${args.path}": only relative imports and "roboscript" are allowed` }] };
        }
        const resolved = resolveImport(files, args.importer, args.path);
        if (!resolved) return { errors: [{ text: `Can't find "${args.path}" from ${args.importer}` }] };
        return { path: resolved, namespace: "ws" };
      });
      build.onLoad({ filter: /.*/, namespace: "ws" }, (args) => {
        const contents = files.get(args.path);
        if (contents === undefined) return { errors: [{ text: `File not found: ${args.path}` }] };
        return { contents, loader: args.path.endsWith(".ts") ? "ts" : "js" };
      });
    },
  };

  try {
    const result = await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      write: false,
      format: "iife",
      globalName: "__bot",
      target: "es2022",
      keepNames: true,
      sourcemap: "external",
      sourcesContent: false,
      outfile: "bot.js", // names the outputs; nothing is written
      logLevel: "silent",
      plugins: [plugin],
    });
    const out = result.outputFiles.find((f) => f.path.endsWith(".js"));
    const map = result.outputFiles.find((f) => f.path.endsWith(".js.map"));
    if (!out || !map) return { ok: false, errors: ["Build produced no output"] };
    return { ok: true, code: out.text, map: new SourceMap(JSON.parse(map.text)) };
  } catch (err) {
    const failure = err as esbuild.BuildFailure;
    if (Array.isArray(failure.errors)) {
      return {
        ok: false,
        errors: failure.errors.map((e) =>
          e.location
            ? `${e.location.file.replace(/^ws:/, "")}:${e.location.line}:${e.location.column + 1}: ${e.text}`
            : e.text,
        ),
      };
    }
    return { ok: false, errors: [String(err)] };
  }
}

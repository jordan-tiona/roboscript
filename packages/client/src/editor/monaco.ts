import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker.js?worker";
import roboscriptTypes from "../generated/roboscript.d.ts?raw";
import { EXAMPLES } from "../workspace/examples";
import type { Path, Workspace } from "../workspace/store";

(globalThis as { MonacoEnvironment?: monaco.Environment }).MonacoEnvironment = {
  getWorker: (_id, label) => (label === "typescript" || label === "javascript" ? new TsWorker() : new EditorWorker()),
};

/** Globals bot code can use besides the `roboscript` module (no DOM, no Node). */
const BOT_GLOBALS = `
interface BotConsole {
  log(...args: unknown[]): void;
  info(...args: unknown[]): void;
  debug(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}
declare var console: BotConsole;
`;

const ts = monaco.typescript;
for (const defaults of [ts.typescriptDefaults, ts.javascriptDefaults]) {
  defaults.setCompilerOptions({
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    lib: ["es2022"],
    strict: true,
    noEmit: true,
    allowJs: true,
    allowNonTsExtensions: true,
  });
  defaults.addExtraLib(roboscriptTypes, "file:///types/roboscript.d.ts");
  defaults.addExtraLib(BOT_GLOBALS, "file:///types/bot-globals.d.ts");
}

export const uriFor = (path: Path) => monaco.Uri.parse(`file:///${path}`);
const languageFor = (path: Path) => (path.endsWith(".ts") ? "typescript" : path.endsWith(".js") ? "javascript" : "plaintext");

/**
 * Keep one Monaco model per file, so imports between files type-check.
 * Call after every workspace change.
 */
export function syncModels(ws: Workspace): void {
  const wanted = new Map<string, Path>();
  for (const p of ws.filePaths()) wanted.set(uriFor(p).toString(), p);
  for (const e of EXAMPLES) wanted.set(uriFor(e.path).toString(), e.path);

  for (const model of monaco.editor.getModels()) {
    const key = model.uri.toString();
    if (!key.startsWith("file:///") || key.startsWith("file:///types/")) continue;
    if (!wanted.has(key)) model.dispose();
  }
  for (const [key, path] of wanted) {
    const content = ws.read(path)?.content ?? "";
    const existing = monaco.editor.getModel(monaco.Uri.parse(key));
    if (!existing) monaco.editor.createModel(content, languageFor(path), uriFor(path));
    else if (existing.getValue() !== content) existing.setValue(content);
  }
}

export { monaco };

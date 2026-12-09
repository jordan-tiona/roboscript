import { useEffect, useRef, useSyncExternalStore } from "react";
import { monaco, syncModels, uriFor } from "./monaco";
import type { Path, Workspace } from "../workspace/store";

interface Props {
  workspace: Workspace;
  path: Path;
  readOnly: boolean;
}

/**
 * One Monaco editor; switches between the workspace's models as the active tab changes.
 * Loaded lazily (see CodePane), so Monaco stays out of the startup bundle.
 */
export function CodeEditor({ workspace, path, readOnly }: Props) {
  // Keep one Monaco model per file in step with the workspace. Declared first, so the
  // models exist before the effects below look them up.
  const version = useSyncExternalStore(workspace.subscribe, workspace.getVersion);
  useEffect(() => syncModels(workspace), [workspace, version]);

  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const viewStates = useRef(new Map<Path, monaco.editor.ICodeEditorViewState | null>());
  const current = useRef<Path | null>(null);

  useEffect(() => {
    const ed = monaco.editor.create(host.current!, {
      theme: "vs-dark",
      automaticLayout: true,
      minimap: { enabled: false },
      fontSize: 13,
      tabSize: 2,
      scrollBeyondLastLine: false,
      fixedOverflowWidgets: true,
    });
    editor.current = ed;
    const sub = ed.onDidChangeModelContent(() => {
      const p = current.current;
      const model = ed.getModel();
      if (p && model && !ed.getOption(monaco.editor.EditorOption.readOnly)) workspace.write(p, model.getValue());
    });
    return () => {
      sub.dispose();
      ed.dispose();
    };
  }, [workspace]);

  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    if (current.current) viewStates.current.set(current.current, ed.saveViewState());
    const model = monaco.editor.getModel(uriFor(path));
    current.current = path;
    ed.setModel(model);
    ed.updateOptions({ readOnly });
    const state = viewStates.current.get(path);
    if (state) ed.restoreViewState(state);
    ed.focus();
  }, [path, readOnly]);

  return <div className="code-editor" ref={host} />;
}

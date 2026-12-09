import { lazy, Suspense, useEffect } from "react";
import { Explorer } from "./Explorer";
import { basename, type Path, type Workspace } from "../workspace/store";

interface Props {
  workspace: Workspace;
  tabs: Path[];
  /** null = the explorer tab. */
  active: Path | null;
  onOpen: (path: Path) => void;
  onActivate: (path: Path | null) => void;
  onClose: (path: Path) => void;
}

// Monaco is most of the app's code: load it in its own chunk, after the first render.
const loadEditor = () => import("./CodeEditor");
const CodeEditor = lazy(() => loadEditor().then((m) => ({ default: m.CodeEditor })));

/** The code window: explorer tab first, then open files (design §8.2). */
export function CodePane({ workspace, tabs, active, onOpen, onActivate, onClose }: Props) {
  // Keep the editor mounted while the explorer tab is showing, so view state survives.
  const file = (active ? workspace.read(active) : undefined) ?? (tabs[0] ? workspace.read(tabs[0]) : undefined);
  // Start the download right away, even if no file is open yet.
  useEffect(() => void loadEditor(), []);
  return (
    <div className="code-pane">
      <div className="tab-bar">
        <button className={`tab explorer-tab${active === null ? " active" : ""}`} onClick={() => onActivate(null)} title="Files">
          ☰ Files
        </button>
        {tabs.map((p) => (
          <div key={p} className={`tab${active === p ? " active" : ""}`} title={p} onClick={() => onActivate(p)}>
            <span>{basename(p)}</span>
            {workspace.read(p)?.readOnly && <span className="tab-badge">read-only</span>}
            <button
              className="tab-close"
              onClick={(e) => {
                e.stopPropagation();
                onClose(p);
              }}
              aria-label={`Close ${p}`}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <div className="code-body">
        <div className="code-explorer" hidden={active !== null}>
          <Explorer workspace={workspace} activePath={active} onOpen={onOpen} />
        </div>
        <div className="code-editor-wrap" hidden={active === null || !file}>
          {file && (
            <Suspense fallback={<div className="code-loading muted">Loading editor…</div>}>
              <CodeEditor workspace={workspace} path={file.path} readOnly={file.readOnly} />
            </Suspense>
          )}
        </div>
      </div>
    </div>
  );
}

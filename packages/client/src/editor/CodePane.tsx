import { CodeEditor } from "./CodeEditor";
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

/** The code window: explorer tab first, then open files (design §8.2). */
export function CodePane({ workspace, tabs, active, onOpen, onActivate, onClose }: Props) {
  // Keep the editor mounted while the explorer tab is showing, so view state survives.
  const file = (active ? workspace.read(active) : undefined) ?? (tabs[0] ? workspace.read(tabs[0]) : undefined);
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
          {file && <CodeEditor workspace={workspace} path={file.path} readOnly={file.readOnly} />}
        </div>
      </div>
    </div>
  );
}

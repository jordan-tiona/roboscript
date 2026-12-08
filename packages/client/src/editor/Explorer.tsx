import { useState } from "react";
import { EXAMPLES } from "../workspace/examples";
import { basename, dirname, EXAMPLES_DIR, type Path, type Workspace } from "../workspace/store";

interface Props {
  workspace: Workspace;
  activePath: Path | null;
  onOpen: (path: Path) => void;
}

interface Node {
  name: string;
  path: Path;
  folder: boolean;
  children: Node[];
}

function buildTree(folders: Path[], files: Path[]): Node[] {
  const root: Node = { name: "", path: "", folder: true, children: [] };
  const byPath = new Map<Path, Node>([["", root]]);
  const ensure = (path: Path): Node => {
    const found = byPath.get(path);
    if (found) return found;
    const node: Node = { name: basename(path), path, folder: true, children: [] };
    byPath.set(path, node);
    ensure(dirname(path)).children.push(node);
    return node;
  };
  folders.forEach(ensure);
  for (const f of files) ensure(dirname(f)).children.push({ name: basename(f), path: f, folder: false, children: [] });
  const sort = (n: Node) => {
    n.children.sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

/** The file explorer tab (design §8.2). Double-click opens a file. */
export function Explorer({ workspace, activePath, onOpen }: Props) {
  const [selected, setSelected] = useState<Path | null>(null);
  const [collapsed, setCollapsed] = useState<Set<Path>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const tree = buildTree(workspace.folderPaths(), workspace.filePaths());
  const isExample = (p: Path | null) => !!p && (p === EXAMPLES_DIR || p.startsWith(`${EXAMPLES_DIR}/`));
  const selectedIsFolder = !!selected && workspace.folderPaths().includes(selected);
  const baseDir = selected && !isExample(selected) ? (selectedIsFolder ? selected : dirname(selected)) : "";

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const newFile = () => run(async () => {
    const name = prompt("New file name (e.g. bots/scout.ts)", baseDir ? `${baseDir}/` : "");
    if (!name) return;
    const path = /\.(ts|js)$/.test(name) ? name : `${name}.ts`;
    await workspace.createFile(path);
    onOpen(path.replace(/^\/+/, ""));
  });
  const newFolder = () => run(async () => {
    const name = prompt("New folder name", baseDir ? `${baseDir}/` : "");
    if (name) await workspace.createFolder(name);
  });
  const rename = () => run(async () => {
    if (!selected || isExample(selected)) return;
    const to = prompt(`Rename or move "${selected}" to`, selected);
    if (to) await workspace.rename(selected, to);
    setSelected(null);
  });
  const remove = () => run(async () => {
    if (!selected || isExample(selected)) return;
    if (!confirm(`Delete "${selected}"${selectedIsFolder ? " and everything in it" : ""}?`)) return;
    await workspace.remove(selected);
    setSelected(null);
  });
  const copyExample = () => run(async () => {
    const example = EXAMPLES.find((e) => e.path === selected);
    if (!example) return;
    const stem = basename(example.path).replace(/\.ts$/, "");
    let path = `bots/${stem}.ts`;
    for (let n = 2; workspace.exists(path); n++) path = `bots/${stem}-${n}.ts`;
    await workspace.createFile(path, example.content);
    onOpen(path);
  });

  const toggle = (p: Path) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(p)) next.delete(p);
      else next.add(p);
      return next;
    });

  const renderNode = (node: Node, depth: number) => (
    <li key={node.path}>
      <div
        className={`tree-row${selected === node.path ? " selected" : ""}${activePath === node.path ? " active" : ""}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        onClick={() => (setSelected(node.path), node.folder && toggle(node.path))}
        onDoubleClick={() => !node.folder && onOpen(node.path)}
        title={node.path}
      >
        <span className="tree-icon">{node.folder ? (collapsed.has(node.path) ? "▸" : "▾") : "·"}</span>
        {node.name}
      </div>
      {node.folder && !collapsed.has(node.path) && node.children.length > 0 && (
        <ul>{node.children.map((c) => renderNode(c, depth + 1))}</ul>
      )}
    </li>
  );

  const examples: Node = {
    name: "examples (read-only)", path: EXAMPLES_DIR, folder: true,
    children: EXAMPLES.map((e) => ({ name: basename(e.path), path: e.path, folder: false, children: [] })),
  };

  return (
    <div className="explorer">
      <div className="explorer-actions">
        <button onClick={newFile}>New file</button>
        <button onClick={newFolder}>New folder</button>
        <button onClick={rename} disabled={!selected || isExample(selected)}>Rename</button>
        <button onClick={remove} disabled={!selected || isExample(selected)}>Delete</button>
        {selected && EXAMPLES.some((e) => e.path === selected) && <button onClick={copyExample}>Copy to workspace</button>}
      </div>
      {error && <div className="explorer-error">{error}</div>}
      <ul className="tree">
        {tree.map((n) => renderNode(n, 0))}
        {renderNode(examples, 0)}
      </ul>
      <p className="explorer-hint">Double-click a file to open it. Any file whose default export is a class extending Robot can be picked as a bot in the arena settings.</p>
    </div>
  );
}

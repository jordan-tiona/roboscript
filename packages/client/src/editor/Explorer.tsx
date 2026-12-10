import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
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

/** An inline name box: renaming a row, or naming a new file or folder in `dir`. */
type Editing =
  | { readonly kind: "rename"; readonly path: Path }
  | { readonly kind: "new"; readonly dir: Path; readonly folder: boolean };

interface Menu {
  readonly x: number;
  readonly y: number;
  /** The row right-clicked, or null for the empty area. */
  readonly target: Path | null;
}

const DRAG_TYPE = "application/x-roboscript-paths";
/** Text files that can be dropped in from the computer. */
const IMPORTABLE = /\.(ts|js|json|md|txt)$/i;

const join = (dir: Path, name: string) => (dir ? `${dir}/${name}` : name);
const isExample = (p: Path) => p === EXAMPLES_DIR || p.startsWith(`${EXAMPLES_DIR}/`);
const within = (p: Path, dir: Path) => p === dir || p.startsWith(`${dir}/`);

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

/** Keeps only the outermost paths: copying or deleting a folder already covers what's in it. */
function outermost(paths: Iterable<Path>): Path[] {
  const all = [...paths];
  return all.filter((p) => !all.some((q) => q !== p && p.startsWith(`${q}/`)));
}

/**
 * The file explorer tab (design §8.2): select with click, Ctrl/⌘-click and Shift-click;
 * drag to move (hold Ctrl or Alt to copy) or drop files in from the computer; right-click
 * or use the keyboard for everything else.
 */
export function Explorer({ workspace, activePath, onOpen }: Props) {
  const [selection, setSelection] = useState<Set<Path>>(new Set());
  const [anchor, setAnchor] = useState<Path | null>(null);
  const [collapsed, setCollapsed] = useState<Set<Path>>(new Set());
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [clipboard, setClipboard] = useState<{ mode: "copy" | "cut"; paths: Path[] } | null>(null);
  const [dropDir, setDropDir] = useState<Path | null>(null);
  const [error, setError] = useState<string | null>(null);
  const treeEl = useRef<HTMLDivElement>(null);
  const dragged = useRef<Path[] | null>(null);

  const tree = buildTree(workspace.folderPaths(), workspace.filePaths());
  const examples: Node = {
    name: "examples (read-only)", path: EXAMPLES_DIR, folder: true,
    children: EXAMPLES.map((e) => ({ name: basename(e.path), path: e.path, folder: false, children: [] })),
  };
  const roots = [...tree, examples];

  // Rows in display order, for Shift-click ranges and arrow keys.
  const rows: Node[] = [];
  const walk = (n: Node) => {
    rows.push(n);
    if (n.folder && !collapsed.has(n.path)) n.children.forEach(walk);
  };
  roots.forEach(walk);
  const nodeAt = new Map(rows.map((n) => [n.path, n]));

  // Forget selected paths that no longer exist.
  const signature = `${workspace.folderPaths().join("|")}:${workspace.filePaths().join("|")}`;
  useEffect(() => {
    setSelection((s) => {
      const kept = [...s].filter((p) => workspace.exists(p) || workspace.read(p));
      return kept.length === s.size ? s : new Set(kept);
    });
  }, [workspace, signature]);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  /** The folder an action on `target` works in: the folder itself, or the one holding the file. */
  const folderFor = (target: Path | null): Path => {
    if (target === null) return "";
    return workspace.isFolder(target) ? target : dirname(target);
  };
  const expand = (dir: Path) => setCollapsed((c) => {
    if (!c.has(dir)) return c;
    const next = new Set(c);
    next.delete(dir);
    return next;
  });
  const toggle = (p: Path) => setCollapsed((c) => {
    const next = new Set(c);
    if (next.has(p)) next.delete(p);
    else next.add(p);
    return next;
  });

  // ── Actions ─────────────────────────────────────────────────────────────────

  const selected = () => outermost(selection);

  const startNew = (target: Path | null, folder: boolean) => {
    const dir = folderFor(target);
    if (isExample(dir)) return setError("examples/ is read-only; copy an example to edit it");
    if (dir) expand(dir);
    setEditing({ kind: "new", dir, folder });
  };

  const commitName = (name: string) => run(async () => {
    const e = editing;
    setEditing(null);
    name = name.trim();
    if (!e || !name) return;
    if (name.includes("/")) throw new Error("Names can't contain /");
    if (e.kind === "rename") {
      const to = join(dirname(e.path), name);
      if (to === e.path) return;
      await workspace.rename(e.path, to);
      setSelection(new Set([to]));
    } else if (e.folder) {
      await workspace.createFolder(join(e.dir, name));
      setSelection(new Set([join(e.dir, name)]));
    } else {
      const path = join(e.dir, /\.\w+$/.test(name) ? name : `${name}.ts`);
      await workspace.createFile(path);
      setSelection(new Set([path]));
      onOpen(path);
    }
  });

  /** Move or copy `paths` into folder `dir`. */
  const transfer = (paths: Path[], dir: Path, mode: "move" | "copy") => run(async () => {
    if (isExample(dir)) throw new Error("examples/ is read-only; copy an example to edit it");
    const done: Path[] = [];
    for (const from of outermost(paths)) {
      if (mode === "move" && !isExample(from)) {
        const to = join(dir, basename(from));
        if (to === from) continue;
        if (within(dir, from)) throw new Error(`Can't move "${from}" into itself`);
        await workspace.rename(from, to);
        done.push(to);
      } else {
        const to = workspace.freePath(dir, basename(from));
        await workspace.copy(from, to);
        done.push(to);
      }
    }
    if (dir) expand(dir);
    if (done.length > 0) setSelection(new Set(done));
  });

  const copy = (paths: Path[]) => paths.length > 0 && setClipboard({ mode: "copy", paths });
  const cut = (paths: Path[]) => {
    const movable = paths.filter((p) => !isExample(p));
    if (movable.length > 0) setClipboard({ mode: "cut", paths: movable });
  };
  const paste = (target: Path | null) => {
    if (!clipboard) return;
    void transfer(clipboard.paths, folderFor(target), clipboard.mode === "cut" ? "move" : "copy");
    if (clipboard.mode === "cut") setClipboard(null);
  };
  const duplicate = (paths: Path[]) => run(async () => {
    const done: Path[] = [];
    for (const from of outermost(paths)) {
      // Examples are copied into the workspace's bots folder.
      const to = workspace.freePath(isExample(from) ? "bots" : dirname(from), basename(from));
      await workspace.copy(from, to);
      done.push(to);
    }
    setSelection(new Set(done));
    if (done.length === 1 && !workspace.isFolder(done[0]!)) onOpen(done[0]!);
  });
  const remove = (paths: Path[]) => run(async () => {
    const targets = outermost(paths).filter((p) => !isExample(p));
    if (targets.length === 0) return;
    const what = targets.length === 1
      ? `"${targets[0]}"${workspace.isFolder(targets[0]!) ? " and everything in it" : ""}`
      : `${targets.length} items`;
    if (!confirm(`Delete ${what}?`)) return;
    for (const p of targets) await workspace.remove(p);
    setSelection(new Set());
  });

  // ── Selection and keyboard ──────────────────────────────────────────────────

  const select = (path: Path, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    if (e.shiftKey && anchor && nodeAt.has(anchor)) {
      const a = rows.findIndex((n) => n.path === anchor);
      const b = rows.findIndex((n) => n.path === path);
      setSelection(new Set(rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((n) => n.path)));
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setSelection((s) => {
        const next = new Set(s);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      });
    } else {
      setSelection(new Set([path]));
    }
    setAnchor(path);
  };

  const onRowClick = (node: Node, e: MouseEvent) => {
    setMenu(null);
    select(node.path, e);
    if (node.folder && !e.shiftKey && !e.ctrlKey && !e.metaKey) toggle(node.path);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing || e.target !== treeEl.current) return;
    const mod = e.ctrlKey || e.metaKey;
    const paths = selected();
    const focus = anchor && nodeAt.has(anchor) ? anchor : null;
    const index = focus ? rows.findIndex((n) => n.path === focus) : -1;
    const moveTo = (i: number) => {
      const n = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (n) select(n.path, { ctrlKey: false, metaKey: false, shiftKey: e.shiftKey });
      if (n && !e.shiftKey) setAnchor(n.path);
    };
    const node = focus ? nodeAt.get(focus) : undefined;
    if (e.key === "ArrowDown") moveTo(index + 1);
    else if (e.key === "ArrowUp") moveTo(index < 0 ? rows.length - 1 : index - 1);
    else if (e.key === "ArrowRight" && node?.folder) expand(node.path);
    else if (e.key === "ArrowLeft" && node) {
      if (node.folder && !collapsed.has(node.path)) toggle(node.path);
      else if (dirname(node.path)) moveTo(rows.findIndex((n) => n.path === dirname(node.path)));
    } else if (e.key === "Enter" && node) {
      if (node.folder) toggle(node.path);
      else onOpen(node.path);
    } else if (e.key === "F2" && node && !isExample(node.path)) setEditing({ kind: "rename", path: node.path });
    else if (e.key === "Delete" || (e.key === "Backspace" && e.metaKey)) void remove(paths);
    else if (mod && e.key.toLowerCase() === "c") copy(paths);
    else if (mod && e.key.toLowerCase() === "x") cut(paths);
    else if (mod && e.key.toLowerCase() === "v") paste(focus);
    else if (mod && e.key.toLowerCase() === "d") void duplicate(paths);
    else if (mod && e.key.toLowerCase() === "a") setSelection(new Set(rows.map((n) => n.path)));
    else if (e.key === "Escape") setSelection(new Set());
    else return;
    e.preventDefault();
  };

  // ── Context menu ────────────────────────────────────────────────────────────

  const openMenu = (e: MouseEvent, target: Path | null) => {
    e.preventDefault();
    e.stopPropagation();
    if (target !== null && !selection.has(target)) {
      setSelection(new Set([target]));
      setAnchor(target);
    }
    if (target === null) setSelection(new Set());
    setMenu({ x: e.clientX, y: e.clientY, target });
    treeEl.current?.focus();
  };

  // ── Drag and drop ───────────────────────────────────────────────────────────

  /** Where a drop on `target` would land, or null if it can't land there. */
  const dropFolder = (target: Path | null, e: DragEvent): Path | null => {
    const dir = folderFor(target);
    if (isExample(dir)) return null;
    const paths = dragged.current;
    if (paths && paths.some((p) => within(dir, p) && workspace.isFolder(p))) return null;
    if (!paths && !e.dataTransfer.types.includes("Files")) return null;
    return dir;
  };
  /** Copy with Ctrl or Alt held, or when everything dragged is a read-only example. */
  const dropMode = (e: DragEvent, paths: Path[]): "move" | "copy" =>
    e.ctrlKey || e.altKey || paths.every(isExample) ? "copy" : "move";
  const onDragStart = (node: Node, e: DragEvent) => {
    if (node.path === EXAMPLES_DIR) return e.preventDefault();
    const paths = selection.has(node.path) ? selected() : [node.path];
    if (!selection.has(node.path)) setSelection(new Set([node.path]));
    dragged.current = paths;
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(paths));
    e.dataTransfer.setData("text/plain", paths.join("\n"));
    e.dataTransfer.effectAllowed = "copyMove";
  };
  const onDragOver = (target: Path | null, e: DragEvent) => {
    e.stopPropagation();
    const dir = dropFolder(target, e);
    if (dir === null) {
      e.dataTransfer.dropEffect = "none";
      setDropDir(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = dragged.current ? dropMode(e, dragged.current) : "copy";
    setDropDir(dir);
  };
  const onDrop = (target: Path | null, e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const dir = dropFolder(target, e);
    const paths = dragged.current;
    setDropDir(null);
    dragged.current = null;
    if (dir === null) return;
    if (paths) {
      void transfer(paths, dir, dropMode(e, paths));
      return;
    }
    // Files dropped in from the computer.
    const files = [...e.dataTransfer.files];
    void run(async () => {
      const skipped = files.filter((f) => !IMPORTABLE.test(f.name)).map((f) => f.name);
      const added: Path[] = [];
      for (const f of files.filter((f) => IMPORTABLE.test(f.name))) {
        const path = workspace.freePath(dir, f.name);
        await workspace.createFile(path, await f.text());
        added.push(path);
      }
      if (dir) expand(dir);
      if (added.length > 0) setSelection(new Set(added));
      if (skipped.length > 0) throw new Error(`Only text files (.ts, .js, .json, .md, .txt) can be added: skipped ${skipped.join(", ")}`);
    });
  };
  const onDragEnd = () => {
    dragged.current = null;
    setDropDir(null);
  };

  // ── Rendering ───────────────────────────────────────────────────────────────

  const nameBox = (initial: string, depth: number, folder: boolean) => (
    <div className="tree-row editing" style={{ paddingLeft: 8 + depth * 14 }}>
      <span className="tree-icon">{folder ? "▸" : "·"}</span>
      <NameInput initial={initial} onCommit={commitName} onCancel={() => setEditing(null)} />
    </div>
  );

  const renderNode = (node: Node, depth: number) => {
    const renaming = editing?.kind === "rename" && editing.path === node.path;
    const open = node.folder && !collapsed.has(node.path);
    const creatingHere = editing?.kind === "new" && editing.dir === node.path && node.folder;
    const classes = [
      "tree-row",
      selection.has(node.path) && "selected",
      activePath === node.path && "active",
      node.folder && dropDir === node.path && "drop-target",
      clipboard?.mode === "cut" && clipboard.paths.includes(node.path) && "cut",
    ].filter(Boolean).join(" ");
    return (
      <li key={node.path} className={node.folder && dropDir === node.path ? "drop-zone" : undefined}>
        {renaming ? nameBox(node.name, depth, node.folder) : (
          <div
            className={classes}
            style={{ paddingLeft: 8 + depth * 14 }}
            title={node.path}
            draggable={node.path !== EXAMPLES_DIR}
            onClick={(e) => onRowClick(node, e)}
            onDoubleClick={() => !node.folder && onOpen(node.path)}
            onContextMenu={(e) => openMenu(e, node.path)}
            onDragStart={(e) => onDragStart(node, e)}
            onDragOver={(e) => onDragOver(node.path, e)}
            onDrop={(e) => onDrop(node.path, e)}
            onDragEnd={onDragEnd}
          >
            <span className="tree-icon">{node.folder ? (open ? "▾" : "▸") : "·"}</span>
            {node.name}
          </div>
        )}
        {open && (node.children.length > 0 || creatingHere) && (
          <ul>
            {creatingHere && nameBox("", depth + 1, editing.folder)}
            {node.children.map((c) => renderNode(c, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  const target = menu?.target ?? null;
  const targets = target === null ? [] : selected();
  const readOnly = targets.length > 0 && targets.every(isExample);
  const targetIsFile = target !== null && targets.length === 1 && !workspace.isFolder(target);
  const pasteBlocked = !clipboard || isExample(folderFor(target));

  return (
    <div className="explorer">
      <div className="explorer-actions">
        <button onClick={() => startNew(anchor && selection.has(anchor) ? anchor : null, false)}>New file</button>
        <button onClick={() => startNew(anchor && selection.has(anchor) ? anchor : null, true)}>New folder</button>
      </div>
      {error && <div className="explorer-error" onClick={() => setError(null)}>{error}</div>}
      <div
        className={`tree-wrap${dropDir === "" ? " drop-target" : ""}`}
        ref={treeEl}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onClick={(e) => e.target === e.currentTarget && (setSelection(new Set()), setMenu(null))}
        onContextMenu={(e) => openMenu(e, null)}
        onDragOver={(e) => onDragOver(null, e)}
        onDrop={(e) => onDrop(null, e)}
        onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as globalThis.Node | null) && setDropDir(null)}
      >
        <ul className="tree">
          {editing?.kind === "new" && editing.dir === "" && nameBox("", 0, editing.folder)}
          {roots.map((n) => renderNode(n, 0))}
        </ul>
        <p className="explorer-hint">
          Double-click a file to open it. Right-click for more, drag to move (hold Ctrl or Alt to copy), or drop files in
          from your computer. Any file whose default export is a class extending Robot can be picked as a bot in the arena
          settings.
        </p>
      </div>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}>
          {targetIsFile && <MenuItem label="Open" onClick={() => onOpen(target)} />}
          {readOnly && <MenuItem label="Copy to workspace" shortcut="Ctrl+D" onClick={() => duplicate(targets)} />}
          {(targetIsFile || readOnly) && <MenuSeparator />}
          <MenuItem label="New file" disabled={isExample(folderFor(target))} onClick={() => startNew(target, false)} />
          <MenuItem label="New folder" disabled={isExample(folderFor(target))} onClick={() => startNew(target, true)} />
          {targets.length > 0 && (
            <>
              <MenuSeparator />
              <MenuItem label="Cut" shortcut="Ctrl+X" disabled={readOnly} onClick={() => cut(targets)} />
              <MenuItem label="Copy" shortcut="Ctrl+C" onClick={() => copy(targets)} />
            </>
          )}
          <MenuItem label="Paste" shortcut="Ctrl+V" disabled={pasteBlocked} onClick={() => paste(target)} />
          {targets.length > 0 && (
            <>
              {!readOnly && <MenuItem label="Duplicate" shortcut="Ctrl+D" onClick={() => duplicate(targets)} />}
              <MenuSeparator />
              <MenuItem
                label="Rename"
                shortcut="F2"
                disabled={readOnly || targets.length !== 1}
                onClick={() => setEditing({ kind: "rename", path: target! })}
              />
              <MenuItem label="Delete" shortcut="Del" disabled={readOnly} onClick={() => remove(targets)} />
              <MenuSeparator />
              <MenuItem label="Copy path" onClick={() => void navigator.clipboard?.writeText(targets.join("\n"))} />
            </>
          )}
        </ContextMenu>
      )}
    </div>
  );
}

/** A text box for a file or folder name. Selects the name without its extension. */
function NameInput({ initial, onCommit, onCancel }: { initial: string; onCommit: (name: string) => void; onCancel: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    const el = input.current!;
    el.focus();
    const dot = initial.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    if (commit) onCommit(input.current!.value);
    else onCancel();
  };
  return (
    <input
      ref={input}
      className="tree-input"
      defaultValue={initial}
      spellCheck={false}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
      onBlur={() => finish(true)}
    />
  );
}

function ContextMenu({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  // Keep the menu on screen.
  useLayoutEffect(() => {
    const box = el.current!.getBoundingClientRect();
    setPos({
      x: Math.max(4, Math.min(x, window.innerWidth - box.width - 4)),
      y: Math.max(4, Math.min(y, window.innerHeight - box.height - 4)),
    });
  }, [x, y]);
  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !el.current?.contains(e.target as globalThis.Node)) onClose();
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", close, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);
  return (
    <div className="context-menu" ref={el} style={{ left: pos.x, top: pos.y }} role="menu" onClick={onClose}>
      {children}
    </div>
  );
}

function MenuItem({ label, shortcut, disabled, onClick }: { label: string; shortcut?: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button className="context-item" role="menuitem" disabled={disabled} onClick={disabled ? undefined : onClick}>
      <span>{label}</span>
      {shortcut && <span className="context-shortcut">{shortcut}</span>}
    </button>
  );
}

const MenuSeparator = () => <div className="context-separator" role="separator" />;

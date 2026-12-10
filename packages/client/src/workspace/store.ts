import { openDB, type IDBPDatabase } from "idb";
import { EXAMPLES, STARTER_BOT } from "./examples";

/** A file path like "bots/my-bot.ts": no leading slash, "/" separators. */
export type Path = string;

export interface FileEntry {
  readonly path: Path;
  readonly content: string;
  /** Read-only built-in example (not stored in IndexedDB). */
  readonly readOnly: boolean;
}

export interface BotCandidate {
  /** Entry file path. Examples live under "examples/". */
  readonly path: Path;
  readonly className: string;
  readonly example: boolean;
}

export const EXAMPLES_DIR = "examples";
const SAVE_DELAY_MS = 500;
const DB_NAME = "roboscript";
const DEFAULT_BOT_RE = /export\s+default\s+class\s+([A-Za-z_$][\w$]*)\s+extends\s+/;

export const isCodeFile = (path: Path) => /\.(ts|js)$/.test(path);
export const dirname = (path: Path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
export const basename = (path: Path) => path.slice(path.lastIndexOf("/") + 1);

/** Normalize user-entered paths: trim, forward slashes, no leading/trailing or doubled slashes. */
export function normalizePath(path: string): Path {
  return path.trim().replace(/\\/g, "/").split("/").filter((s) => s.length > 0 && s !== ".").join("/");
}

/**
 * The player's files, held in memory and saved to IndexedDB (design §7).
 * Example bots appear read-only under examples/.
 */
export class Workspace {
  private files = new Map<Path, string>();
  private folders = new Set<Path>();
  private readonly timers = new Map<Path, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Set<() => void>();
  private readonly moveListeners = new Set<(from: Path, to: Path) => void>();
  private version = 0;

  private constructor(private readonly db: IDBPDatabase) {}

  static async open(): Promise<Workspace> {
    const db = await openDB(DB_NAME, 1, {
      upgrade(db) {
        db.createObjectStore("files");
        db.createObjectStore("folders");
      },
    });
    const ws = new Workspace(db);
    const tx = db.transaction(["files", "folders"]);
    const [paths, contents, folders] = await Promise.all([
      tx.objectStore("files").getAllKeys(),
      tx.objectStore("files").getAll(),
      tx.objectStore("folders").getAllKeys(),
    ]);
    paths.forEach((p, i) => ws.files.set(String(p), String(contents[i])));
    folders.forEach((f) => ws.folders.add(String(f)));
    if (ws.files.size === 0 && ws.folders.size === 0) {
      await ws.createFile(STARTER_BOT.path, STARTER_BOT.content);
    }
    return ws;
  }

  // ── Subscription (for useSyncExternalStore) ────────────────────────────────

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;

  /** Called when a file or folder is renamed or moved, before subscribers hear of the change. */
  onMove(fn: (from: Path, to: Path) => void): () => void {
    this.moveListeners.add(fn);
    return () => this.moveListeners.delete(fn);
  }

  private changed(): void {
    this.version++;
    for (const fn of this.listeners) fn();
  }

  // ── Reading ────────────────────────────────────────────────────────────────

  read(path: Path): FileEntry | undefined {
    const example = EXAMPLES.find((e) => e.path === path);
    if (example) return { path, content: example.content, readOnly: true };
    const content = this.files.get(path);
    return content === undefined ? undefined : { path, content, readOnly: false };
  }

  /** All workspace file paths, sorted. */
  filePaths(): Path[] {
    return [...this.files.keys()].sort();
  }

  /** All folders, including ones implied by file paths. */
  folderPaths(): Path[] {
    const all = new Set(this.folders);
    for (const p of this.files.keys()) {
      for (let d = dirname(p); d; d = dirname(d)) all.add(d);
    }
    return [...all].sort();
  }

  /** Workspace files as a map, for bundling. */
  snapshot(): Map<Path, string> {
    return new Map(this.files);
  }

  /** Files that look like bots: a default-exported class that extends something (design §7). */
  botCandidates(): BotCandidate[] {
    const found: BotCandidate[] = [];
    for (const e of EXAMPLES) {
      const m = DEFAULT_BOT_RE.exec(e.content);
      if (m) found.push({ path: e.path, className: m[1]!, example: true });
    }
    for (const path of this.filePaths()) {
      if (!isCodeFile(path)) continue;
      const m = DEFAULT_BOT_RE.exec(this.files.get(path)!);
      if (m) found.push({ path, className: m[1]!, example: false });
    }
    return found;
  }

  exists(path: Path): boolean {
    return this.files.has(path) || this.folderPaths().includes(path) || path === EXAMPLES_DIR;
  }

  isFolder(path: Path): boolean {
    return path === EXAMPLES_DIR || this.folderPaths().includes(path);
  }

  /**
   * A free path for `name` in folder `dir`: the name itself, or with " copy", " copy 2", …
   * before the extension.
   */
  freePath(dir: Path, name: string): Path {
    const join = (n: string) => (dir ? `${dir}/${n}` : n);
    if (!this.exists(join(name))) return join(name);
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    for (let n = 1; ; n++) {
      const candidate = join(`${stem} copy${n > 1 ? ` ${n}` : ""}${ext}`);
      if (!this.exists(candidate)) return candidate;
    }
  }

  // ── Writing ────────────────────────────────────────────────────────────────

  /** Update a file's content; saved after a short pause in typing. */
  write(path: Path, content: string): void {
    if (!this.files.has(path) || this.files.get(path) === content) return;
    this.files.set(path, content);
    clearTimeout(this.timers.get(path));
    this.timers.set(path, setTimeout(() => {
      this.timers.delete(path);
      void this.db.put("files", content, path);
    }, SAVE_DELAY_MS));
    this.changed();
  }

  /** Save any pending edits right away. */
  async flush(): Promise<void> {
    const pending = [...this.timers.keys()];
    for (const p of pending) clearTimeout(this.timers.get(p));
    this.timers.clear();
    await Promise.all(pending.map((p) => this.files.has(p) && this.db.put("files", this.files.get(p)!, p)));
  }

  async createFile(path: Path, content = ""): Promise<void> {
    path = normalizePath(path);
    this.assertWritable(path);
    if (this.exists(path)) throw new Error(`"${path}" already exists`);
    this.files.set(path, content);
    await this.db.put("files", content, path);
    this.changed();
  }

  async createFolder(path: Path): Promise<void> {
    path = normalizePath(path);
    this.assertWritable(path);
    if (this.exists(path)) throw new Error(`"${path}" already exists`);
    this.folders.add(path);
    await this.db.put("folders", true, path);
    this.changed();
  }

  /** Rename or move a file or folder (with everything inside it). */
  async rename(from: Path, to: Path): Promise<void> {
    to = normalizePath(to);
    this.assertWritable(from);
    this.assertWritable(to);
    if (from === to) return;
    if (this.exists(to)) throw new Error(`"${to}" already exists`);
    if (to.startsWith(`${from}/`)) throw new Error(`Can't move "${from}" into itself`);
    await this.flush();
    const tx = this.db.transaction(["files", "folders"], "readwrite");
    const moves: [Path, Path][] = [];
    for (const p of this.files.keys()) {
      if (p === from || p.startsWith(`${from}/`)) moves.push([p, to + p.slice(from.length)]);
    }
    for (const [a, b] of moves) {
      const content = this.files.get(a)!;
      this.files.delete(a);
      this.files.set(b, content);
      void tx.objectStore("files").delete(a);
      void tx.objectStore("files").put(content, b);
    }
    for (const f of [...this.folders]) {
      if (f === from || f.startsWith(`${from}/`)) {
        this.folders.delete(f);
        this.folders.add(to + f.slice(from.length));
        void tx.objectStore("folders").delete(f);
        void tx.objectStore("folders").put(true, to + f.slice(from.length));
      }
    }
    await tx.done;
    for (const fn of this.moveListeners) fn(from, to);
    this.changed();
  }

  /** Copy a file, or a folder and everything inside it, to `to`. Examples can be copied out. */
  async copy(from: Path, to: Path): Promise<void> {
    to = normalizePath(to);
    this.assertWritable(to);
    if (this.exists(to)) throw new Error(`"${to}" already exists`);
    if (to.startsWith(`${from}/`)) throw new Error(`Can't copy "${from}" into itself`);
    await this.flush();
    const files: [Path, string][] = [];
    const folders: Path[] = [];
    const sources = [...this.files].concat(EXAMPLES.map((e) => [e.path, e.content] as [Path, string]));
    for (const [p, content] of sources) {
      if (p === from || p.startsWith(`${from}/`)) files.push([to + p.slice(from.length), content]);
    }
    if (this.isFolder(from)) {
      folders.push(to);
      for (const f of this.folderPaths()) if (f.startsWith(`${from}/`)) folders.push(to + f.slice(from.length));
    }
    if (files.length === 0 && folders.length === 0) throw new Error(`"${from}" doesn't exist`);
    const tx = this.db.transaction(["files", "folders"], "readwrite");
    for (const [p, content] of files) {
      this.files.set(p, content);
      void tx.objectStore("files").put(content, p);
    }
    for (const f of folders) {
      this.folders.add(f);
      void tx.objectStore("folders").put(true, f);
    }
    await tx.done;
    this.changed();
  }

  /** Delete a file, or a folder and everything inside it. */
  async remove(path: Path): Promise<void> {
    this.assertWritable(path);
    const tx = this.db.transaction(["files", "folders"], "readwrite");
    for (const p of [...this.files.keys()]) {
      if (p === path || p.startsWith(`${path}/`)) {
        clearTimeout(this.timers.get(p));
        this.timers.delete(p);
        this.files.delete(p);
        void tx.objectStore("files").delete(p);
      }
    }
    for (const f of [...this.folders]) {
      if (f === path || f.startsWith(`${path}/`)) {
        this.folders.delete(f);
        void tx.objectStore("folders").delete(f);
      }
    }
    await tx.done;
    this.changed();
  }

  private assertWritable(path: Path): void {
    if (!path) throw new Error("A name is required");
    if (path === EXAMPLES_DIR || path.startsWith(`${EXAMPLES_DIR}/`)) {
      throw new Error("examples/ is read-only; copy an example to edit it");
    }
  }
}

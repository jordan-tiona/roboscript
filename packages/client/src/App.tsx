import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import { ArenaPane } from "./arena/ArenaPane";
import { CodePane } from "./editor/CodePane";
import type { Path, Workspace } from "./workspace/store";

type Pane = "code" | "arena";
const TABS_KEY = "roboscript.tabs";
const FOCUS_KEY = "roboscript.focus";
const SPLIT_KEY = "roboscript.split";
/** The code pane's default share of the width. */
const DEFAULT_SPLIT = 0.25;
/** Neither pane gets narrower than this, in CSS pixels. */
const MIN_PANE = 260;

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return matches;
}

/**
 * The development screen (design §8.1): code and arena panes side by side, split by a
 * draggable divider. On narrow screens one pane fills the screen and a header button
 * switches between them.
 */
export function App({ workspace }: { workspace: Workspace }) {
  const version = useSyncExternalStore(workspace.subscribe, workspace.getVersion);
  const [focus, setFocus] = useState<Pane>(() => (localStorage.getItem(FOCUS_KEY) === "code" ? "code" : "arena"));
  const [tabs, setTabs] = useState<Path[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(TABS_KEY) ?? "[]") as Path[];
    } catch {
      return [];
    }
  });
  const [active, setActive] = useState<Path | null>(tabs[0] ?? null);
  const [split, setSplit] = useState(() => {
    const saved = Number(localStorage.getItem(SPLIT_KEY));
    return saved > 0 && saved < 1 ? saved : DEFAULT_SPLIT;
  });
  const [dragging, setDragging] = useState(false);
  const panes = useRef<HTMLElement>(null);
  const narrow = useMediaQuery("(max-width: 1279px)");

  // Tabs follow files that are renamed or moved, alone or with their folder.
  useEffect(() => workspace.onMove((from, to) => {
    const follow = (p: Path) => (p === from || p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
    setTabs((t) => t.map(follow));
    setActive((a) => (a === null ? a : follow(a)));
  }), [workspace]);

  // Keep open tabs in step with the workspace (the editor keeps its own models in step).
  useEffect(() => {
    setTabs((t) => t.filter((p) => workspace.read(p)));
    setActive((a) => (a && !workspace.read(a) ? null : a));
  }, [workspace, version]);

  useEffect(() => localStorage.setItem(TABS_KEY, JSON.stringify(tabs)), [tabs]);
  useEffect(() => localStorage.setItem(FOCUS_KEY, focus), [focus]);
  useEffect(() => {
    if (!dragging) localStorage.setItem(SPLIT_KEY, String(split));
  }, [split, dragging]);

  /** Sets the split from a fraction, keeping both panes at least MIN_PANE wide. */
  const resize = (fraction: number) => {
    const total = panes.current?.clientWidth ?? 0;
    const min = total > 0 ? Math.min(0.5, MIN_PANE / total) : 0.1;
    setSplit(Math.min(1 - min, Math.max(min, fraction)));
  };
  const onDividerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onDividerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging || !panes.current) return;
    const box = panes.current.getBoundingClientRect();
    resize((e.clientX - box.left) / box.width);
  };
  const onDividerKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 0.1 : 0.02;
    if (e.key === "ArrowLeft") resize(split - step);
    else if (e.key === "ArrowRight") resize(split + step);
    else if (e.key === "Home") resize(0);
    else if (e.key === "End") resize(1);
    else return;
    e.preventDefault();
  };

  // Only structural changes (new/renamed bots) should reset candidates, but recomputing is cheap.
  const candidates = useMemo(() => workspace.botCandidates(), [workspace, version]);

  const open = (path: Path) => {
    setTabs((t) => (t.includes(path) ? t : [...t, path]));
    setActive(path);
    if (narrow) setFocus("code");
  };
  const close = (path: Path) => {
    setTabs((t) => {
      const next = t.filter((p) => p !== path);
      if (active === path) setActive(next[Math.max(0, t.indexOf(path) - 1)] ?? null);
      return next;
    });
  };

  const width = (pane: Pane) => {
    if (narrow) return focus === pane ? "100%" : "0";
    return `${(pane === "code" ? split : 1 - split) * 100}%`;
  };
  const other: Pane = focus === "code" ? "arena" : "code";

  return (
    <div className={dragging ? "app resizing" : "app"}>
      <header className="app-header">
        <span className="logo">roboscript</span>
        <span className="muted">development</span>
        <div className="spacer" />
        {narrow && (
          <button className="icon-button" onClick={() => setFocus(other)} title={`Show ${other}`} aria-label={`Show ${other}`}>
            {other === "code" ? <CodeIcon /> : <ArenaIcon />}
          </button>
        )}
      </header>
      <main className="panes" ref={panes}>
        <section className="pane" style={{ width: width("code") }} hidden={narrow && focus !== "code"}>
          <CodePane workspace={workspace} tabs={tabs} active={active} onOpen={open} onActivate={setActive} onClose={close} />
        </section>
        {!narrow && (
          <div
            className="divider"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize panes"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(split * 100)}
            tabIndex={0}
            title="Drag to resize. Double-click to reset."
            onPointerDown={onDividerDown}
            onPointerMove={onDividerMove}
            onPointerUp={() => setDragging(false)}
            onPointerCancel={() => setDragging(false)}
            onDoubleClick={() => resize(DEFAULT_SPLIT)}
            onKeyDown={onDividerKey}
          />
        )}
        <section className="pane" style={{ width: width("arena") }} hidden={narrow && focus !== "arena"}>
          <ArenaPane workspace={workspace} candidates={candidates} />
        </section>
      </main>
    </div>
  );
}

const CodeIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="8 6 2 12 8 18" />
    <polyline points="16 6 22 12 16 18" />
  </svg>
);

const ArenaIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="2.5" />
    <line x1="12" y1="1" x2="12" y2="5" />
    <line x1="12" y1="19" x2="12" y2="23" />
    <line x1="1" y1="12" x2="5" y2="12" />
    <line x1="19" y1="12" x2="23" y2="12" />
  </svg>
);

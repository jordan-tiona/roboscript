import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ArenaPane } from "./arena/ArenaPane";
import { CodePane } from "./editor/CodePane";
import { syncModels } from "./editor/monaco";
import type { Path, Workspace } from "./workspace/store";

type Pane = "code" | "arena";
const TABS_KEY = "roboscript.tabs";
const FOCUS_KEY = "roboscript.focus";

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

/** The development screen (design §8.1): code and arena panes, one of them focused. */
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
  const narrow = useMediaQuery("(max-width: 1279px)");

  // Keep Monaco models and open tabs in step with the workspace.
  useEffect(() => {
    syncModels(workspace);
    setTabs((t) => t.filter((p) => workspace.read(p)));
    setActive((a) => (a && !workspace.read(a) ? null : a));
  }, [workspace, version]);

  useEffect(() => localStorage.setItem(TABS_KEY, JSON.stringify(tabs)), [tabs]);
  useEffect(() => localStorage.setItem(FOCUS_KEY, focus), [focus]);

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

  const width = (pane: Pane) => (narrow ? (focus === pane ? "100%" : "0") : focus === pane ? "75%" : "25%");

  return (
    <div className="app">
      <header className="app-header">
        <span className="logo">roboscript</span>
        <span className="muted">development</span>
        <div className="spacer" />
        <button onClick={() => setFocus(focus === "code" ? "arena" : "code")} title="Swap which pane is larger">
          {narrow ? (focus === "code" ? "Show arena" : "Show code") : "⇄ Swap panes"}
        </button>
      </header>
      <main className="panes">
        <section className="pane" style={{ width: width("code") }} hidden={narrow && focus !== "code"}>
          <CodePane workspace={workspace} tabs={tabs} active={active} onOpen={open} onActivate={setActive} onClose={close} />
        </section>
        <section className="pane" style={{ width: width("arena") }} hidden={narrow && focus !== "arena"}>
          <ArenaPane workspace={workspace} candidates={candidates} />
        </section>
      </main>
    </div>
  );
}

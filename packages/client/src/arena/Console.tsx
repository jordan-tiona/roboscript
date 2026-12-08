import { useEffect, useRef, useState } from "react";
import type { MatchLogLine } from "@roboscript/runtime";
import type { BotInfo } from "./match";

interface Props {
  lines: readonly MatchLogLine[];
  bots: readonly BotInfo[];
  /** Only lines up to this tick are shown, so logs stay in sync with playback. */
  upToTick: number;
}

/** Console under the arena (design §8.3): the player's bot by default, any bot on demand. */
export function Console({ lines, bots, upToTick }: Props) {
  const [filter, setFilter] = useState<"player" | "all" | number>("player");
  const [showNotes, setShowNotes] = useState(true);
  const body = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const shown = lines.filter(
    (l) =>
      l.tick <= upToTick &&
      (showNotes || l.level !== "note") &&
      (filter === "all" || (filter === "player" ? l.botId === 0 : l.botId === filter)),
  );

  useEffect(() => {
    const el = body.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [shown.length]);

  return (
    <div className="console">
      <div className="console-bar">
        <span className="console-title">Console</span>
        <select
          value={String(filter)}
          onChange={(e) => {
            const v = e.target.value;
            setFilter(v === "player" || v === "all" ? v : Number(v));
          }}
        >
          <option value="player">Your bot</option>
          <option value="all">All bots</option>
          {bots.slice(1).map((b) => (
            <option key={b.id} value={b.id}>{b.name}</option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={showNotes} onChange={(e) => setShowNotes(e.target.checked)} /> engine notes
        </label>
      </div>
      <div
        className="console-body"
        ref={body}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {shown.length === 0 && <div className="console-empty">No output yet.</div>}
        {shown.map((l, i) => (
          <div key={i} className={`console-line level-${l.level}`}>
            <span className="console-tick">{l.tick}</span>
            {filter !== "player" && (
              <span className="console-bot" style={{ color: bots[l.botId]?.color }}>{bots[l.botId]?.name}</span>
            )}
            <span className="console-text">{l.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

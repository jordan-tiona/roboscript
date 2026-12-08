import { useState } from "react";
import { MAX_BOTS } from "@roboscript/engine";
import { MAPS } from "../maps";
import type { BotCandidate } from "../workspace/store";
import { randomSeed, type ArenaSettings } from "./settings";

interface Props {
  initial: ArenaSettings;
  candidates: readonly BotCandidate[];
  onSave: (settings: ArenaSettings) => void;
  onCancel: () => void;
}

const label = (c: BotCandidate) => `${c.className} — ${c.path}`;

/** Test arena settings: map, your bot, opponents, seed (design §8.3). */
export function SettingsDialog({ initial, candidates, onSave, onCancel }: Props) {
  const [s, setS] = useState(initial);
  const own = candidates.filter((c) => !c.example);
  const examples = candidates.filter((c) => c.example);
  const options = (
    <>
      {own.length > 0 && (
        <optgroup label="Your bots">
          {own.map((c) => <option key={c.path} value={c.path}>{label(c)}</option>)}
        </optgroup>
      )}
      <optgroup label="Examples">
        {examples.map((c) => <option key={c.path} value={c.path}>{label(c)}</option>)}
      </optgroup>
    </>
  );
  const setOpponent = (i: number, path: string) =>
    setS({ ...s, opponents: s.opponents.map((p, j) => (j === i ? path : p)) });

  return (
    <div className="dialog-backdrop" onClick={onCancel}>
      <div className="dialog" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Arena settings">
        <h2>Arena settings</h2>
        <label className="field">
          <span>Map</span>
          <select value={s.map} onChange={(e) => setS({ ...s, map: e.target.value })}>
            {MAPS.map((m) => <option key={m.name} value={m.name}>{m.name} ({m.width}×{m.height})</option>)}
          </select>
        </label>
        <label className="field">
          <span>Your bot</span>
          <select value={s.player} onChange={(e) => setS({ ...s, player: e.target.value })}>{options}</select>
        </label>
        <div className="field">
          <span>Opponents ({s.opponents.length}/{MAX_BOTS - 1})</span>
          <div className="opponents">
            {s.opponents.map((p, i) => (
              <div key={i} className="opponent-row">
                <select value={p} onChange={(e) => setOpponent(i, e.target.value)}>{options}</select>
                <button onClick={() => setS({ ...s, opponents: s.opponents.filter((_, j) => j !== i) })} aria-label="Remove opponent">×</button>
              </div>
            ))}
            <button
              disabled={s.opponents.length >= MAX_BOTS - 1 || candidates.length === 0}
              onClick={() => setS({ ...s, opponents: [...s.opponents, s.opponents.at(-1) ?? candidates[0]!.path] })}
            >
              Add opponent
            </button>
          </div>
        </div>
        <label className="field">
          <span>Seed</span>
          <div className="seed-row">
            <input type="number" value={s.seed} onChange={(e) => setS({ ...s, seed: Number(e.target.value) || 0 })} />
            <button onClick={() => setS({ ...s, seed: randomSeed() })}>Random</button>
          </div>
        </label>
        <label className="field">
          <span>Time limit (ticks, 15/s)</span>
          <input
            type="number"
            min={150}
            step={150}
            value={s.tickLimit}
            onChange={(e) => setS({ ...s, tickLimit: Math.max(150, Number(e.target.value) || 0) })}
          />
        </label>
        <div className="dialog-actions">
          <button onClick={onCancel}>Cancel</button>
          <button className="primary" disabled={!s.player || s.opponents.length === 0} onClick={() => onSave(s)}>Save</button>
        </div>
      </div>
    </div>
  );
}

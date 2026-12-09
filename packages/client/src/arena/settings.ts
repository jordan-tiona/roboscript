import { DEFAULT_TICK_LIMIT, MAX_BOTS } from "@roboscript/engine";
import type { BotCandidate, Path } from "../workspace/store";
import { MAPS } from "../maps";

export interface ArenaSettings {
  readonly map: string;
  /** Entry file of the player's bot. */
  readonly player: Path;
  /** Entry files of the opponents (examples or the player's own bots). */
  readonly opponents: readonly Path[];
  readonly seed: number;
  readonly tickLimit: number;
}

const KEY = "roboscript.arena";

export const randomSeed = () => Math.floor(Math.random() * 1_000_000);

export function defaultSettings(candidates: readonly BotCandidate[]): ArenaSettings {
  const own = candidates.find((c) => !c.example) ?? candidates[0];
  const examples = candidates.filter((c) => c.example).map((c) => c.path);
  const opponents = Array.from({ length: 5 }, (_, i) => examples[i % Math.max(1, examples.length)]!).filter(Boolean);
  return { map: MAPS[0]!.name, player: own?.path ?? "", opponents, seed: randomSeed(), tickLimit: DEFAULT_TICK_LIMIT };
}

/** Load saved settings, dropping bots that no longer exist. */
export function loadSettings(candidates: readonly BotCandidate[]): ArenaSettings {
  const fallback = defaultSettings(candidates);
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw) as Partial<ArenaSettings>;
    const valid = new Set(candidates.map((c) => c.path));
    return {
      map: typeof saved.map === "string" && MAPS.some((m) => m.name === saved.map) ? saved.map : fallback.map,
      player: saved.player && valid.has(saved.player) ? saved.player : fallback.player,
      opponents: (saved.opponents ?? fallback.opponents).filter((p) => valid.has(p)).slice(0, MAX_BOTS - 1),
      seed: typeof saved.seed === "number" ? saved.seed : fallback.seed,
      tickLimit: typeof saved.tickLimit === "number" ? saved.tickLimit : fallback.tickLimit,
    };
  } catch {
    return fallback;
  }
}

export function saveSettings(settings: ArenaSettings): void {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

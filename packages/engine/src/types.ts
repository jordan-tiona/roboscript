import type { MapData } from "./map.js";
import type { Vec2 } from "./math.js";
import type { ZoneState } from "./zone.js";

export type BotId = number;

/**
 * A bot's standing orders (§5.2). Amounts are relative to the body and are counted
 * down by the engine as they are carried out.
 */
export interface Request {
  /** Remaining distance in tiles: + forward, − backward. Infinity = keep going. */
  ahead: number;
  /** Remaining distance in tiles: + right, − left. */
  strafe: number;
  /** Remaining angle in radians: + clockwise, − counterclockwise. */
  turn: number;
  /** Speed cap in tiles/s. The per-direction limits still apply. */
  speed: number;
  /** Fire at this bot whenever possible. Cleared when the target leaves view. */
  fire: BotId | null;
}

export const emptyRequest = (): Request => ({ ahead: 0, strafe: 0, turn: 0, speed: Infinity, fire: null });

/** A frozen snapshot of a visible enemy, taken on `tick`. */
export interface EnemySnapshot {
  readonly id: BotId;
  readonly tick: number;
  readonly position: Vec2;
  readonly velocity: Vec2;
  readonly heading: number;
  /** Combat visible fraction from the observer (walls and cover), 0–1. */
  readonly visibleFraction: number;
  /** Distance from the observer at `tick`. */
  readonly distance: number;
}

export interface SelfState {
  readonly id: BotId;
  readonly position: Vec2;
  readonly velocity: Vec2;
  readonly heading: number;
  readonly health: number;
  readonly shield: number;
  /** Ticks until the gun can fire again. */
  readonly gunCooldown: number;
}

// ── Events (§5.3) ────────────────────────────────────────────────────────────

export type GameEvent =
  | { readonly type: "enemySpotted"; readonly enemy: EnemySnapshot }
  | { readonly type: "enemyLost"; readonly enemy: EnemySnapshot }
  | {
      readonly type: "hitBy";
      readonly attackerId: BotId;
      readonly from: Vec2;
      /** Absolute angle from you toward the attacker. */
      readonly angle: number;
      readonly damage: number;
      readonly shieldDamage: number;
      readonly healthDamage: number;
    }
  | { readonly type: "missedBy"; readonly attackerId: BotId; readonly from: Vec2; readonly angle: number }
  | { readonly type: "shieldBroken"; readonly overflow: number }
  | { readonly type: "shieldRestored" }
  | { readonly type: "shotHit"; readonly target: EnemySnapshot; readonly damage: number; readonly hitChance: number }
  | { readonly type: "shotMissed"; readonly target: EnemySnapshot; readonly hitChance: number }
  | {
      readonly type: "enemyShieldBroken";
      readonly enemy: EnemySnapshot;
      readonly byYou: boolean;
      /** Present if the attacker was visible to you. */
      readonly attackerId?: BotId;
    }
  | { readonly type: "enemyDestroyed"; readonly enemy: EnemySnapshot; readonly byYou: boolean }
  | { readonly type: "collision"; readonly with: "wall" | "cover" | BotId; readonly at: Vec2 }
  /** A zone stage began: `zone.next` is the new circle. Sent to every bot. */
  | { readonly type: "zoneAnnounced"; readonly zone: ZoneState };

export type GameEventType = GameEvent["type"];

/** Everything a bot is told at the start of a tick. */
export interface Observation {
  readonly tick: number;
  readonly self: SelfState;
  readonly enemies: readonly EnemySnapshot[];
  readonly aliveCount: number;
  readonly zone: ZoneState;
  readonly events: readonly GameEvent[];
  /** Standing orders with remaining amounts after last tick. */
  readonly request: Request;
}

/** Sent once to each bot before tick 0. */
export interface MatchInfo {
  readonly botId: BotId;
  readonly botCount: number;
  readonly map: MapData;
  /** Seed for this bot's own random number generator. */
  readonly seed: number;
}

// ── Results and rendering ────────────────────────────────────────────────────

export interface BotFrame {
  readonly id: BotId;
  readonly x: number;
  readonly y: number;
  readonly heading: number;
  readonly health: number;
  readonly shield: number;
  readonly alive: boolean;
  /** Ticks until the gun can fire again (0 = ready). */
  readonly gunCooldown: number;
  /** Speed in tiles/s. */
  readonly speed: number;
  /** The bot's standing orders after this tick: what's left of ahead, strafe and turn, and its fire target. */
  readonly request: Readonly<Request>;
}

export interface ShotFrame {
  readonly shooter: BotId;
  readonly target: BotId;
  readonly from: Vec2;
  readonly to: Vec2;
  readonly hit: boolean;
}

/** One tick's worth of drawable state, after the tick resolved. */
export interface Frame {
  readonly tick: number;
  readonly bots: readonly BotFrame[];
  readonly shots: readonly ShotFrame[];
  /** For each bot, the ids of the bots it can see. */
  readonly seen: Readonly<Record<BotId, readonly BotId[]>>;
  readonly zone: ZoneState;
}

export interface Placement {
  readonly id: BotId;
  /** 1 = winner. Bots eliminated on the same tick share a placement. */
  readonly place: number;
  /** Tick of elimination, or null if alive at the end. */
  readonly eliminatedTick: number | null;
  readonly kills: number;
}

export interface MatchResult {
  readonly ticks: number;
  readonly placements: readonly Placement[];
}

// Every tunable number in the game lives here. See docs/design.md §4.

export const TICKS_PER_SECOND = 15;
export const DT = 1 / TICKS_PER_SECOND;
/** Timings are tuned in seconds; the engine counts ticks. */
const ticks = (seconds: number) => Math.round(seconds * TICKS_PER_SECOND);

// ── Bots and movement (§4.3) ─────────────────────────────────────────────────
export const BOT_RADIUS = 0.4;
/** Max turn rate in radians per second (120°/s). */
export const MAX_TURN_RATE = (2 * Math.PI) / 3;
/** Max speeds in tiles per second, by direction of travel relative to heading. */
export const SPEED_FORWARD = 5;
export const SPEED_STRAFE = 3.5;
export const SPEED_REVERSE = 2.5;
/** Tiles per second squared. 0 → full speed in 0.5 s, full speed → 0 in 0.25 s. */
export const ACCELERATION = 10;
export const DECELERATION = 20;

// ── Visibility and cover (§4.4, §4.5) ────────────────────────────────────────
export const VISION_RANGE = 96;
/** Rays cast across the target's diameter to compute the visible fraction. */
export const VISIBILITY_SAMPLES = 9;
/** Fraction of a ray blocked by cover that counts for the target. */
export const COVER_BLOCK = 0.6;
/** Cover counts only within this distance of the target, and not within it of the shooter. */
export const COVER_REACH = 1.5;

// ── Health, shield, armor (§4.3, §4.7) ───────────────────────────────────────
export const MAX_HEALTH = 100;
export const MAX_SHIELD = 30;
/** Ticks without taking damage before the shield starts regenerating (5 s). */
export const SHIELD_REGEN_DELAY = ticks(5);
/** Shield regained per second once regenerating (full in 3 s). */
export const SHIELD_REGEN_PER_SECOND = 10;
export const SHIELD_REGEN_PER_TICK = SHIELD_REGEN_PER_SECOND / TICKS_PER_SECOND;

/** Half-angle of the front (and rear) armor cones. */
export const ARMOR_CONE = Math.PI / 4;
export const ARMOR_FRONT = 0.8;
export const ARMOR_SIDE = 1.0;
export const ARMOR_REAR = 1.25;

// ── M1 rifle (§4.6) ──────────────────────────────────────────────────────────
export const RIFLE = {
  /** Ticks between shots (1.25 s). */
  cooldown: ticks(1.25),
  /** Per hit, before armor. 12 kills a full bot (130) in 11 side hits, about 13 s. */
  damage: 12,
  /** Accuracy is 100% out to this distance, then falls off (no hard range; see accuracyAt). */
  accurateRange: 30,
  /** Distance where accuracy is down to 50%. */
  halfAccuracyRange: 45,
  /** How sharply accuracy falls past accurateRange. Higher is sharper with a thinner tail. */
  accuracyFalloff: 3,
  /** Half-angle of the firing arc around the heading (±45°). */
  arc: Math.PI / 4,
} as const;

/** Hit chance curve p = (1+a)v / (1+av). a = 1 gives 2/3 at half visible. */
export const HIT_CURVE_A = 1;

// ── Shrinking zone (§4.8) ────────────────────────────────────────────────────
/**
 * The zone's stages. Each stage announces its circle, waits `wait` seconds, then shrinks
 * the safe circle onto it over `shrink` seconds. `radius` is a fraction of half the map's
 * longer side. Bots outside the safe circle lose `damagePerSecond` health (the shield
 * doesn't absorb it). After the last stage the circle is closed. Long waits and quick
 * shrinks: the edge moves at roughly a bot's top speed, so a bot that leaves when the
 * circle is announced makes it and one that waits for the edge doesn't.
 */
export const ZONE_STAGES: readonly ZoneStage[] = [
  { wait: 70, shrink: 20, radius: 0.8, damagePerSecond: 2 },
  { wait: 50, shrink: 15, radius: 0.47, damagePerSecond: 3 },
  { wait: 35, shrink: 10, radius: 0.23, damagePerSecond: 5 },
  { wait: 25, shrink: 8, radius: 0.09, damagePerSecond: 8 },
  { wait: 20, shrink: 7, radius: 0, damagePerSecond: 12 },
];

export interface ZoneStage {
  /** Seconds between announcing the circle and starting to shrink. */
  readonly wait: number;
  /** Seconds the shrink takes. */
  readonly shrink: number;
  /** Final radius, as a fraction of half the map's longer side. */
  readonly radius: number;
  readonly damagePerSecond: number;
}

// ── Match ────────────────────────────────────────────────────────────────────
/** 5 minutes. */
export const DEFAULT_TICK_LIMIT = ticks(5 * 60);
export const MAX_BOTS = 10;

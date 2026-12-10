import { TICKS_PER_SECOND, ZONE_STAGES, type ZoneStage } from "./constants.js";
import type { GameMap } from "./map.js";
import { distance, type Vec2 } from "./math.js";
import { hashSeed, Rng } from "./rng.js";

export interface Circle {
  readonly center: Vec2;
  readonly radius: number;
}

/** What every bot knows about the shrinking zone this tick (§4.8). */
export interface ZoneState {
  /** 1-based stage number; the stage's circle is `next`. */
  readonly stage: number;
  /**
   * "waiting": `next` is announced, the safe circle hasn't started moving.
   * "shrinking": the safe circle is moving onto `next`.
   * "closed": the last stage is over; `center`/`radius` won't change again.
   */
  readonly phase: "waiting" | "shrinking" | "closed";
  /** The safe circle: bots outside it take damage. */
  readonly center: Vec2;
  readonly radius: number;
  /** Where the safe circle ends up at the end of this stage. */
  readonly next: Circle;
  /** Ticks until the phase changes. Infinity once closed. */
  readonly ticksLeft: number;
  /** Health lost per second outside the safe circle. The shield doesn't absorb it. */
  readonly damagePerSecond: number;
}

interface PlannedStage {
  readonly start: number;
  readonly shrinkStart: number;
  readonly end: number;
  readonly from: Circle;
  readonly to: Circle;
  readonly damagePerSecond: number;
}

/**
 * The whole zone for a match, fixed at the start from the match seed. Each circle lies
 * inside the one before it, inside the map, and is centered on a walkable tile, so the
 * last circle (radius 0) is a spot a bot can stand on. Bots only learn each circle when
 * its stage begins.
 */
export class ZonePlan {
  private readonly stages: PlannedStage[] = [];

  constructor(map: GameMap, seed: number, schedule: readonly ZoneStage[] = ZONE_STAGES) {
    const rng = new Rng(hashSeed(seed, "zone"));
    const half = Math.max(map.width, map.height) / 2;
    let prev: Circle = { center: map.center, radius: Math.hypot(map.width, map.height) / 2 + 1 };
    let tick = 0;
    for (const stage of schedule) {
      const radius = stage.radius * half;
      const to: Circle = { center: pickCenter(map, rng, prev, radius), radius };
      const shrinkStart = tick + Math.round(stage.wait * TICKS_PER_SECOND);
      const end = shrinkStart + Math.round(stage.shrink * TICKS_PER_SECOND);
      this.stages.push({ start: tick, shrinkStart, end, from: prev, to, damagePerSecond: stage.damagePerSecond });
      prev = to;
      tick = end;
    }
  }

  /** Ticks at which a new stage (and its circle) is announced. */
  get announcements(): readonly number[] {
    return this.stages.map((s) => s.start);
  }

  /** The zone at `tick`. */
  at(tick: number): ZoneState {
    const last = this.stages.at(-1);
    if (!last) {
      const everywhere: Circle = { center: { x: 0, y: 0 }, radius: Infinity };
      return { stage: 0, phase: "closed", ...everywhere, next: everywhere, ticksLeft: Infinity, damagePerSecond: 0 };
    }
    const index = this.stages.findIndex((s) => tick < s.end);
    if (index === -1) {
      return {
        stage: this.stages.length, phase: "closed", center: last.to.center, radius: last.to.radius, next: last.to,
        ticksLeft: Infinity, damagePerSecond: last.damagePerSecond,
      };
    }
    const s = this.stages[index]!;
    const common = { stage: index + 1, next: s.to, damagePerSecond: s.damagePerSecond };
    if (tick < s.shrinkStart) {
      return { ...common, phase: "waiting", center: s.from.center, radius: s.from.radius, ticksLeft: s.shrinkStart - tick };
    }
    const t = (tick - s.shrinkStart) / (s.end - s.shrinkStart);
    const lerp = (a: number, b: number) => a + (b - a) * t;
    return {
      ...common,
      phase: "shrinking",
      center: { x: lerp(s.from.center.x, s.to.center.x), y: lerp(s.from.center.y, s.to.center.y) },
      radius: lerp(s.from.radius, s.to.radius),
      ticksLeft: s.end - tick,
    };
  }
}

/** True if `point` is inside `circle` (the zone's safe circle by default). */
export function insideCircle(circle: Circle, point: Vec2): boolean {
  return distance(circle.center, point) <= circle.radius;
}

/**
 * A center for a circle of `radius` that keeps it inside `outer` and inside the map,
 * on a walkable tile. Falls back to the walkable tile nearest the outer center.
 */
function pickCenter(map: GameMap, rng: Rng, outer: Circle, radius: number): Vec2 {
  const slack = Math.max(0, outer.radius - radius);
  const lo = (size: number) => Math.min(radius, size / 2);
  const hi = (size: number) => size - lo(size);
  for (let attempt = 0; attempt < 500; attempt++) {
    const angle = rng.next() * 2 * Math.PI;
    const r = slack * Math.sqrt(rng.next());
    const tx = Math.floor(outer.center.x + Math.cos(angle) * r);
    const ty = Math.floor(outer.center.y + Math.sin(angle) * r);
    const c = { x: tx + 0.5, y: ty + 0.5 };
    if (c.x < lo(map.width) || c.x > hi(map.width) || c.y < lo(map.height) || c.y > hi(map.height)) continue;
    if (distance(c, outer.center) <= slack && map.isWalkable(tx, ty)) return c;
  }
  return nearestWalkable(map, outer.center);
}

function nearestWalkable(map: GameMap, p: Vec2): Vec2 {
  const cx = Math.floor(p.x);
  const cy = Math.floor(p.y);
  const maxRing = Math.max(map.width, map.height);
  for (let ring = 0; ring <= maxRing; ring++) {
    let best: Vec2 | null = null;
    for (let y = cy - ring; y <= cy + ring; y++) {
      for (let x = cx - ring; x <= cx + ring; x++) {
        if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== ring || !map.isWalkable(x, y)) continue;
        const c = { x: x + 0.5, y: y + 0.5 };
        if (!best || distance(c, p) < distance(best, p)) best = c;
      }
    }
    if (best) return best;
  }
  return { x: p.x, y: p.y };
}

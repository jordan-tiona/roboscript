import { BOT_RADIUS, COVER_BLOCK, COVER_REACH, VISIBILITY_SAMPLES, VISION_RANGE } from "./constants.js";
import { Tile, traceTiles, type GameMap } from "./map.js";
import { distance, distanceToRect, type Vec2 } from "./math.js";

export interface VisibilityResult {
  /** Fraction of the target not hidden by walls, 0–1. Decides whether the target is seen. */
  readonly sight: number;
  /** Fraction used for combat: walls plus counted cover, 0–1. */
  readonly combat: number;
}

const NONE: VisibilityResult = { sight: 0, combat: 0 };

/**
 * How much of a bot-sized target at `target` the observer at `from` can see (§4.4, §4.5).
 * Rays go from the observer's center to sample points across the target's diameter,
 * perpendicular to the line between them. Walls stop a ray. Cover tiles reduce a ray to
 * (1 - COVER_BLOCK) if they are within COVER_REACH of the target and not of the observer.
 * Ignores vision range; see `isSeen`.
 */
export function visibleFraction(map: GameMap, from: Vec2, target: Vec2, radius = BOT_RADIUS): VisibilityResult {
  const dx = target.x - from.x;
  const dy = target.y - from.y;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) return { sight: 1, combat: 1 };
  // Perpendicular unit vector.
  const px = -dy / dist;
  const py = dx / dist;

  let sight = 0;
  let combat = 0;
  for (let i = 0; i < VISIBILITY_SAMPLES; i++) {
    // Midpoints of K equal slices across the diameter, so every sample is inside the disk.
    const t = -1 + (2 * i + 1) / VISIBILITY_SAMPLES;
    const sx = target.x + px * radius * t;
    const sy = target.y + py * radius * t;

    let blocked = false;
    let covered = false;
    traceTiles(from.x, from.y, sx, sy, (tx, ty) => {
      const tile = map.tile(tx, ty);
      if (tile === Tile.Wall) {
        blocked = true;
        return true;
      }
      if (tile === Tile.Cover && !covered) {
        const nearTarget = distanceToRect(target, tx, ty, tx + 1, ty + 1) <= COVER_REACH;
        const nearShooter = distanceToRect(from, tx, ty, tx + 1, ty + 1) <= COVER_REACH;
        if (nearTarget && !nearShooter) covered = true;
      }
      return false;
    });
    if (blocked) continue;
    sight += 1;
    combat += covered ? 1 - COVER_BLOCK : 1;
  }
  if (sight === 0) return NONE;
  return { sight: sight / VISIBILITY_SAMPLES, combat: combat / VISIBILITY_SAMPLES };
}

/** True if a target is within vision range and at least partly visible past walls. */
export function isSeen(map: GameMap, from: Vec2, target: Vec2): boolean {
  if (distance(from, target) > VISION_RANGE) return false;
  return visibleFraction(map, from, target).sight > 0;
}

/** True if nothing but floor and cover lies on the straight line between two points. */
export function hasLineOfSight(map: GameMap, from: Vec2, to: Vec2): boolean {
  return !traceTiles(from.x, from.y, to.x, to.y, (tx, ty) => map.tile(tx, ty) === Tile.Wall);
}

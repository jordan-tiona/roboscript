import { ARMOR_CONE, ARMOR_FRONT, ARMOR_REAR, ARMOR_SIDE, HIT_CURVE_A, RIFLE } from "./constants.js";
import { angleDiff, angleTo, clamp, type Vec2 } from "./math.js";

/** Hit chance from the combat visible fraction alone: (1+a)v / (1+av) (§4.6). */
export function exposureAccuracy(visibleFraction: number): number {
  const v = clamp(visibleFraction, 0, 1);
  return ((1 + HIT_CURVE_A) * v) / (1 + HIT_CURVE_A * v);
}

/**
 * Hit chance from distance alone (§4.6): 1 out to `accurateRange`, then
 * 1 / (1 + ((d - accurateRange) / (halfAccuracyRange - accurateRange))^k).
 * With the M1 rifle: 100% at 10 tiles, 50% at 15, 11% at 20, 4% at 25, 1% at 32. Never zero.
 */
export function accuracyAt(dist: number): number {
  if (dist <= RIFLE.accurateRange) return 1;
  const x = (dist - RIFLE.accurateRange) / (RIFLE.halfAccuracyRange - RIFLE.accurateRange);
  return 1 / (1 + x ** RIFLE.accuracyFalloff);
}

/** Chance a shot hits: exposure accuracy × distance accuracy. */
export function hitChance(visibleFraction: number, dist: number): number {
  return exposureAccuracy(visibleFraction) * accuracyAt(dist);
}

/** Damage multiplier for a shot arriving at a bot with `heading` from `shooterPos` (§4.3). */
export function armorMultiplier(heading: number, targetPos: Vec2, shooterPos: Vec2): number {
  const rel = Math.abs(angleDiff(heading, angleTo(targetPos, shooterPos)));
  if (rel <= ARMOR_CONE) return ARMOR_FRONT;
  if (rel >= Math.PI - ARMOR_CONE) return ARMOR_REAR;
  return ARMOR_SIDE;
}

/** Angle (radians, ≥ 0) between the heading and the direction to `target`. */
export function offArcAngle(heading: number, from: Vec2, target: Vec2): number {
  return Math.abs(angleDiff(heading, angleTo(from, target)));
}

/** True if `target` is inside the rifle's firing arc. */
export function inArc(heading: number, from: Vec2, target: Vec2): boolean {
  return offArcAngle(heading, from, target) <= RIFLE.arc + 1e-9;
}

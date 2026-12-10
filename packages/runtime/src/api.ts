// Everything a bot can `import from "roboscript"`.
export { Robot } from "./robot.js";
export type {
  Enemy, HitByEvent, MissedByEvent, ShieldBrokenEvent, ShotHitEvent, ShotMissedEvent, EnemyShieldBrokenEvent,
  EnemyDestroyedEvent, CollisionEvent, MatchEnd, CpuInfo, Zone,
} from "./robot.js";
export {
  Tile, GameMap,
  vec, add, sub, scale, dot, length, distance, normalize, fromAngle, angleTo, angleDiff, normalizeAngle, clamp,
  TICKS_PER_SECOND, BOT_RADIUS, VISION_RANGE, RIFLE, MAX_HEALTH, MAX_SHIELD,
  SPEED_FORWARD, SPEED_STRAFE, SPEED_REVERSE, MAX_TURN_RATE,
} from "@roboscript/engine";
export type { Vec2, BotId, Request, GameEvent, Circle } from "@roboscript/engine";
export { findPath, canWalkStraight } from "./pathfinding.js";

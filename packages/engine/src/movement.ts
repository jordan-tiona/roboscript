import {
  ACCELERATION, BOT_RADIUS, DECELERATION, DT, MAX_TURN_RATE, SPEED_FORWARD, SPEED_REVERSE, SPEED_STRAFE,
} from "./constants.js";
import { Tile, type GameMap } from "./map.js";
import { clamp, normalizeAngle, type Vec2 } from "./math.js";
import type { Request } from "./types.js";

/** Mutable physical state the movement rules operate on. */
export interface Body {
  pos: { x: number; y: number };
  vel: { x: number; y: number };
  heading: number;
  request: Request;
}

/**
 * Max speed for moving at `relAngle` relative to the heading (§4.3):
 * SPEED_FORWARD, SPEED_STRAFE and SPEED_REVERSE, interpolated by the cosine.
 */
export function maxSpeedFor(relAngle: number): number {
  const c = Math.cos(relAngle);
  return c >= 0
    ? SPEED_STRAFE + (SPEED_FORWARD - SPEED_STRAFE) * c
    : SPEED_STRAFE + (SPEED_REVERSE - SPEED_STRAFE) * -c;
}

const EPS = 1e-6;
/** Stand-in for Infinity when computing a direction from remaining amounts. */
const BIG = 1e6;

/** Count a remaining amount down, stopping at zero instead of overshooting. */
function consume(remaining: number, used: number): number {
  if (!Number.isFinite(remaining) || remaining === 0) return remaining;
  const next = remaining - used;
  if (Math.abs(next) < EPS || Math.sign(next) !== Math.sign(remaining)) return 0;
  return next;
}

/** Turn toward the remaining `turn` amount at up to the max turn rate. */
export function applyTurn(body: Body): void {
  const maxTurn = MAX_TURN_RATE * DT;
  const t = clamp(body.request.turn, -maxTurn, maxTurn);
  body.heading = normalizeAngle(body.heading + t);
  body.request.turn = consume(body.request.turn, t);
}

/**
 * Accelerate toward the remaining `ahead`/`strafe` amounts and move one tick.
 * Brakes so the amounts run out exactly. Does not resolve collisions.
 */
export function applyMovement(body: Body): void {
  const r = body.request;
  const bx = clamp(r.ahead, -BIG, BIG);
  const by = clamp(r.strafe, -BIG, BIG);
  const remaining = Math.hypot(bx, by);

  const fx = Math.cos(body.heading);
  const fy = Math.sin(body.heading);
  // Right of the heading (clockwise 90°, y down).
  const rx = -fy;
  const ry = fx;

  let desiredX = 0;
  let desiredY = 0;
  let dirX = 0;
  let dirY = 0;
  if (remaining > EPS) {
    const ux = bx / remaining;
    const uy = by / remaining;
    dirX = fx * ux + rx * uy;
    dirY = fy * ux + ry * uy;
    const cap = Math.min(maxSpeedFor(Math.atan2(uy, ux)), Math.max(0, r.speed));
    const speed = Math.min(cap, Math.sqrt(2 * DECELERATION * remaining));
    desiredX = dirX * speed;
    desiredY = dirY * speed;
  }

  const dvx = desiredX - body.vel.x;
  const dvy = desiredY - body.vel.y;
  const dv = Math.hypot(dvx, dvy);
  const slowing = Math.hypot(desiredX, desiredY) < Math.hypot(body.vel.x, body.vel.y);
  const maxDv = (slowing ? DECELERATION : ACCELERATION) * DT;
  if (dv <= maxDv) {
    body.vel.x = desiredX;
    body.vel.y = desiredY;
  } else {
    body.vel.x += (dvx / dv) * maxDv;
    body.vel.y += (dvy / dv) * maxDv;
  }

  let stepX = body.vel.x * DT;
  let stepY = body.vel.y * DT;

  // Arrive exactly instead of overshooting.
  if (remaining > EPS && Number.isFinite(r.ahead) && Number.isFinite(r.strafe)) {
    const along = stepX * dirX + stepY * dirY;
    if (along >= remaining - EPS) {
      stepX = dirX * remaining;
      stepY = dirY * remaining;
      body.vel.x = 0;
      body.vel.y = 0;
    }
  }

  body.pos.x += stepX;
  body.pos.y += stepY;
  r.ahead = consume(r.ahead, stepX * fx + stepY * fy);
  r.strafe = consume(r.strafe, stepX * rx + stepY * ry);
}

/**
 * Push a bot out of any wall or cover tile it overlaps.
 * Returns the first solid tile hit and the contact point, or null.
 */
export function resolveTileCollisions(
  map: GameMap,
  pos: { x: number; y: number },
  radius = BOT_RADIUS,
): { tile: Tile; at: Vec2 } | null {
  let hit: { tile: Tile; at: Vec2 } | null = null;
  for (let iter = 0; iter < 4; iter++) {
    let pushed = false;
    const minX = Math.floor(pos.x - radius);
    const maxX = Math.floor(pos.x + radius);
    const minY = Math.floor(pos.y - radius);
    const maxY = Math.floor(pos.y + radius);
    for (let ty = minY; ty <= maxY; ty++) {
      for (let tx = minX; tx <= maxX; tx++) {
        const tile = map.tile(tx, ty);
        if (tile === Tile.Floor) continue;
        const cx = clamp(pos.x, tx, tx + 1);
        const cy = clamp(pos.y, ty, ty + 1);
        const dx = pos.x - cx;
        const dy = pos.y - cy;
        const d = Math.hypot(dx, dy);
        if (d >= radius - 1e-9) continue;
        if (d > 1e-9) {
          pos.x += (dx / d) * (radius - d);
          pos.y += (dy / d) * (radius - d);
        } else {
          // Center inside the tile: push out along the shortest axis.
          const left = pos.x - tx, right = tx + 1 - pos.x, up = pos.y - ty, down = ty + 1 - pos.y;
          const m = Math.min(left, right, up, down);
          if (m === left) pos.x = tx - radius;
          else if (m === right) pos.x = tx + 1 + radius;
          else if (m === up) pos.y = ty - radius;
          else pos.y = ty + 1 + radius;
        }
        hit ??= { tile, at: { x: cx, y: cy } };
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  return hit;
}

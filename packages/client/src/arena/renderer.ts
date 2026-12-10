import {
  angleDiff, BOT_RADIUS, MAX_HEALTH, MAX_SHIELD, RIFLE, Tile, traceTiles, VISION_RANGE,
  type BotFrame, type BotId, type Circle, type Frame, type GameMap, type ShotFrame, type ZoneState,
} from "@roboscript/engine";
import type { BotInfo } from "./match";

/** What the camera looks at: a bot, the whole map, or a spot the user dragged to. */
export type Camera =
  | { readonly kind: "follow"; readonly botId: BotId }
  | { readonly kind: "map" }
  | { readonly kind: "free"; readonly x: number; readonly y: number };

/** What was drawn, in canvas (device) pixels, so the pane can turn pointer positions into map positions. */
export interface DrawnView {
  /** Map position at the canvas center, and device pixels per tile. */
  readonly cx: number;
  readonly cy: number;
  readonly scale: number;
  /** The minimap's top-left corner and pixels per tile, if one was drawn. */
  readonly minimap: { readonly x: number; readonly y: number; readonly k: number } | null;
  /** Bots drawn this frame, with their radius on screen. */
  readonly bots: readonly { readonly id: BotId; readonly x: number; readonly y: number }[];
  readonly botRadius: number;
}

/** Default follow-camera view radius in tiles (half the shorter side): a little past accurate range. */
export const DEFAULT_VIEW_RADIUS = Math.round(RIFLE.accurateRange * 1.4);
export const MIN_VIEW_RADIUS = 10;

export interface DrawOptions {
  readonly map: GameMap;
  /** Frame at floor(cursor) and the one after it, for interpolation. */
  readonly from: Frame;
  readonly to: Frame;
  readonly t: number;
  /** Shots from the last few frames, newest last. */
  readonly recentShots: readonly (readonly ShotFrame[])[];
  readonly bots: readonly BotInfo[];
  readonly playerId: BotId;
  readonly camera: Camera;
  /** Follow and free camera zoom: tiles from the view's center to its nearest edge. */
  readonly viewRadius: number;
  /** Show only what the followed bot (or your bot, in map and free view) can see. */
  readonly fog: boolean;
  /** Device pixels per CSS pixel, for sizing overlays. */
  readonly dpr: number;
}

const COLORS = {
  background: "#14161a",
  floor: "#1e2228",
  grid: "#23282f",
  wall: "#4a5260",
  wallEdge: "#5d6675",
  cover: "#7a6343",
  fog: [8, 9, 11, 158] as const,
  vision: "rgba(255, 255, 255, 0.12)",
  accurate: "rgba(255, 220, 120, 0.18)",
  zoneOutside: "rgba(190, 50, 120, 0.2)",
  zoneEdge: "rgba(235, 90, 160, 0.9)",
  zoneNext: "rgba(255, 255, 255, 0.75)",
};

/** Below this many pixels per tile, terrain is drawn from a cached image instead of tile by tile. */
const DIRECT_TILE_PX = 8;
const TERRAIN_PX = 4;

// ── Caches ───────────────────────────────────────────────────────────────────

let terrain: { map: GameMap; canvas: HTMLCanvasElement } | null = null;

/** The whole map drawn once at TERRAIN_PX per tile. */
function terrainCanvas(map: GameMap): HTMLCanvasElement {
  if (terrain?.map === map) return terrain.canvas;
  const P = TERRAIN_PX;
  const canvas = document.createElement("canvas");
  canvas.width = map.width * P;
  canvas.height = map.height * P;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(canvas.width, canvas.height);
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  const floor = rgb(COLORS.floor);
  const wall = rgb(COLORS.wall);
  const edge = rgb(COLORS.wallEdge);
  const cover = rgb(COLORS.cover);
  for (let ty = 0; ty < map.height; ty++) {
    for (let tx = 0; tx < map.width; tx++) {
      const tile = map.tile(tx, ty);
      for (let py = 0; py < P; py++) {
        for (let px = 0; px < P; px++) {
          let c = floor;
          if (tile === Tile.Wall) c = py === 0 ? edge : wall;
          else if (tile === Tile.Cover && px > 0 && py > 0 && px < P - 1 && py < P - 1) c = cover;
          const o = ((ty * P + py) * canvas.width + tx * P + px) * 4;
          img.data[o] = c[0];
          img.data[o + 1] = c[1];
          img.data[o + 2] = c[2];
          img.data[o + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  terrain = { map, canvas };
  return canvas;
}

let fogCache: { map: GameMap; key: number; canvas: HTMLCanvasElement } | null = null;

/** A one-pixel-per-tile overlay darkening every tile not visible from (x, y). */
function fogCanvas(map: GameMap, x: number, y: number): HTMLCanvasElement {
  const ox = Math.floor(x);
  const oy = Math.floor(y);
  const key = oy * map.width + ox;
  if (fogCache?.map === map && fogCache.key === key) return fogCache.canvas;
  const visible = fieldOfView(map, ox, oy, VISION_RANGE);
  const canvas = fogCache?.map === map ? fogCache.canvas : document.createElement("canvas");
  canvas.width = map.width;
  canvas.height = map.height;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(map.width, map.height);
  const [r, g, b, a] = COLORS.fog;
  for (let i = 0; i < visible.length; i++) {
    if (visible[i]) continue;
    img.data[i * 4] = r;
    img.data[i * 4 + 1] = g;
    img.data[i * 4 + 2] = b;
    img.data[i * 4 + 3] = a;
  }
  ctx.putImageData(img, 0, 0);
  fogCache = { map, key, canvas };
  return canvas;
}

/**
 * Tiles visible from tile (ox, oy) within `radius`, by symmetric shadowcasting
 * (Albert Ford's algorithm). Walls block sight; cover doesn't. This is for drawing
 * only: the engine's own visibility uses continuous positions and partial exposure.
 */
export function fieldOfView(map: GameMap, ox: number, oy: number, radius: number): Uint8Array {
  const W = map.width;
  const out = new Uint8Array(W * map.height);
  const r2 = radius * radius;
  const reveal = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= W || y >= map.height) return;
    if ((x - ox) ** 2 + (y - oy) ** 2 <= r2) out[y * W + x] = 1;
  };
  const blocks = (x: number, y: number) => map.tile(x, y) === Tile.Wall;
  reveal(ox, oy);
  // Quadrants: each maps (depth, col) to a tile.
  const quadrants: ((d: number, c: number) => [number, number])[] = [
    (d, c) => [ox + c, oy - d],
    (d, c) => [ox + d, oy + c],
    (d, c) => [ox + c, oy + d],
    (d, c) => [ox - d, oy + c],
  ];
  for (const tf of quadrants) {
    const rows: [number, number, number][] = [[1, -1, 1]]; // depth, start slope, end slope
    while (rows.length > 0) {
      const row = rows.pop()!;
      const depth = row[0];
      let start = row[1];
      const end = row[2];
      if (depth > radius) continue;
      const minCol = Math.floor(depth * start + 0.5);
      const maxCol = Math.ceil(depth * end - 0.5);
      let prevWall: boolean | null = null;
      for (let col = minCol; col <= maxCol; col++) {
        const [x, y] = tf(depth, col);
        const wall = blocks(x, y);
        if (wall || (col >= depth * start && col <= depth * end)) reveal(x, y);
        if (prevWall === true && !wall) start = (2 * col - 1) / (2 * depth);
        if (prevWall === false && wall) rows.push([depth + 1, start, (2 * col - 1) / (2 * depth)]);
        prevWall = wall;
      }
      if (prevWall === false) rows.push([depth + 1, start, end]);
    }
  }
  return out;
}

/** The safe circle between two frames. */
function lerpZone(a: ZoneState, b: ZoneState, t: number): Circle {
  return {
    center: { x: a.center.x + (b.center.x - a.center.x) * t, y: a.center.y + (b.center.y - a.center.y) * t },
    radius: a.radius + (b.radius - a.radius) * t,
  };
}

/**
 * The zone in screen space: everything outside the safe circle tinted, its edge, and the
 * next circle dashed. `X`/`Y` map tiles to pixels and `k` is pixels per tile.
 */
function drawZone(
  ctx: CanvasRenderingContext2D, zone: ZoneState, safe: Circle, map: GameMap,
  X: (x: number) => number, Y: (y: number) => number, k: number, dpr: number,
): void {
  if (!Number.isFinite(safe.radius)) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(X(0), Y(0), map.width * k, map.height * k);
  ctx.clip();
  ctx.beginPath();
  ctx.rect(X(0), Y(0), map.width * k, map.height * k);
  ctx.arc(X(safe.center.x), Y(safe.center.y), safe.radius * k, 0, Math.PI * 2);
  ctx.fillStyle = COLORS.zoneOutside;
  ctx.fill("evenodd");
  ctx.strokeStyle = COLORS.zoneEdge;
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  ctx.arc(X(safe.center.x), Y(safe.center.y), safe.radius * k, 0, Math.PI * 2);
  ctx.stroke();
  if (zone.phase !== "closed") {
    ctx.strokeStyle = COLORS.zoneNext;
    ctx.lineWidth = 1.5 * dpr;
    ctx.setLineDash([8 * dpr, 6 * dpr]);
    ctx.beginPath();
    ctx.arc(X(zone.next.center.x), Y(zone.next.center.y), Math.max(zone.next.radius * k, 3 * dpr), 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function lerpBot(a: BotFrame, b: BotFrame | undefined, t: number): BotFrame {
  if (!b || !a.alive) return a;
  return {
    ...b,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    heading: a.heading + angleDiff(a.heading, b.heading) * t,
    alive: b.alive || t < 1,
  };
}

// ── Shots ────────────────────────────────────────────────────────────────────
//
// Hits and misses are decided when the gun fires; the streak is only a picture
// of it. A hit's streak homes on where its target is now, so it always lands on
// the bot. A miss flies a little wide of the target and on past it until it
// strikes a wall or runs out of range.

/** Streak speed, in tiles per tick (240 tiles/s). */
const BULLET_SPEED = 16;
/** Streak length in tiles, so it scales with zoom, and its floor in CSS pixels. */
const STREAK_TILES = 1.4;
const STREAK_MIN_PX = 5;
/** How far a miss can carry past its target before it fades out. */
const MISS_CARRY = 40;
/** Length of the impact flash, in ticks. */
const IMPACT_TICKS = 4;
/** Frames of shots the pane must pass in so every streak and impact can finish. */
export const SHOT_TRAIL_FRAMES = Math.ceil((VISION_RANGE + MISS_CARRY) / BULLET_SPEED + IMPACT_TICKS) + 1;

/** A miss's straight path: where it starts, its direction, how far it goes, and whether it ends on a wall. */
interface MissPath {
  readonly ux: number;
  readonly uy: number;
  readonly length: number;
  readonly wall: boolean;
}

const missPaths = new WeakMap<ShotFrame, MissPath>();

function missPath(map: GameMap, shot: ShotFrame): MissPath {
  const cached = missPaths.get(shot);
  if (cached) return cached;
  const dx = shot.to.x - shot.from.x;
  const dy = shot.to.y - shot.from.y;
  const dist = Math.hypot(dx, dy) || 1;
  // Wide of the target by a bit more than a bot's radius, to one side or the other.
  const side = (shot.shooter + shot.target) % 2 ? 1 : -1;
  const off = BOT_RADIUS * 2.2 * side;
  const ax = shot.to.x + (-dy / dist) * off;
  const ay = shot.to.y + (dx / dist) * off;
  const aim = Math.hypot(ax - shot.from.x, ay - shot.from.y) || 1;
  const ux = (ax - shot.from.x) / aim;
  const uy = (ay - shot.from.y) / aim;
  const max = aim + MISS_CARRY;
  let length = max;
  let wall = false;
  traceTiles(shot.from.x, shot.from.y, shot.from.x + ux * max, shot.from.y + uy * max, (tx, ty) => {
    if (map.tile(tx, ty) !== Tile.Wall) return false;
    // Where the ray enters this tile (slab method).
    const tx0 = ux === 0 ? -Infinity : Math.min((tx - shot.from.x) / ux, (tx + 1 - shot.from.x) / ux);
    const ty0 = uy === 0 ? -Infinity : Math.min((ty - shot.from.y) / uy, (ty + 1 - shot.from.y) / uy);
    length = Math.max(0, Math.max(tx0, ty0));
    wall = true;
    return true;
  });
  const path = { ux, uy, length, wall };
  missPaths.set(shot, path);
  return path;
}

/** A streak from its tail to its head, brightest at the head. */
function drawStreak(
  ctx: CanvasRenderingContext2D, hx: number, hy: number, ux: number, uy: number, len: number,
  color: string, width: number, alpha: number,
): void {
  const tx = hx - ux * len;
  const ty = hy - uy * len;
  const g = ctx.createLinearGradient(tx, ty, hx, hy);
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(0.6, color);
  g.addColorStop(1, "#fff");
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = g;
  ctx.lineWidth = width;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(tx, ty);
  ctx.lineTo(hx, hy);
  ctx.stroke();
}

/** A burst where a shot lands: a quick flash, a ring, and sparks thrown back along the shot. */
function drawImpact(
  ctx: CanvasRenderingContext2D, x: number, y: number, ux: number, uy: number, size: number,
  color: string, p: number, seed: number,
): void {
  const fade = 1 - p;
  ctx.lineCap = "round";
  // Flash.
  ctx.globalAlpha = fade * fade;
  ctx.fillStyle = "#fff";
  ctx.beginPath();
  ctx.arc(x, y, size * (0.35 + 0.25 * p), 0, Math.PI * 2);
  ctx.fill();
  // Ring.
  ctx.globalAlpha = fade * 0.8;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, size * 0.15);
  ctx.beginPath();
  ctx.arc(x, y, size * (0.3 + 0.9 * p), 0, Math.PI * 2);
  ctx.stroke();
  // Sparks, spread around the way the shot came from.
  const back = Math.atan2(-uy, -ux);
  ctx.lineWidth = Math.max(1, size * 0.1);
  for (let k = 0; k < 4; k++) {
    const a = back + (((seed * 7 + k * 13) % 11) / 10 - 0.5) * 2.2;
    const r0 = size * (0.3 + p * 0.9);
    const r1 = r0 + size * 0.45 * fade;
    ctx.globalAlpha = fade;
    ctx.strokeStyle = k % 2 ? color : "#ffe9a8";
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
    ctx.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
    ctx.stroke();
  }
}

// ── Drawing ──────────────────────────────────────────────────────────────────

/** Draw one interpolated frame of the arena. */
export function drawArena(ctx: CanvasRenderingContext2D, opts: DrawOptions): DrawnView {
  const { map, from, to, t, bots, playerId, camera, dpr } = opts;
  const { width, height } = ctx.canvas;
  const current = from.bots.map((b) => lerpBot(b, to.bots[b.id], t));

  // Camera: follow a bot at the chosen zoom, or fit the whole map.
  const followed = camera.kind === "follow" ? current[camera.botId] : undefined;
  let s: number;
  let cx: number;
  let cy: number;
  if (followed) {
    s = Math.min(width, height) / (2 * opts.viewRadius);
    cx = followed.x;
    cy = followed.y;
  } else if (camera.kind === "free") {
    s = Math.min(width, height) / (2 * opts.viewRadius);
    cx = camera.x;
    cy = camera.y;
  } else {
    s = Math.min(width / map.width, height / map.height);
    cx = map.width / 2;
    cy = map.height / 2;
  }
  const ox = width / 2 - cx * s;
  const oy = height / 2 - cy * s;
  const X = (x: number) => ox + x * s;
  const Y = (y: number) => oy + y * s;
  // Snap tile edges to whole pixels so neighbouring tiles don't leave seams.
  const TX = (x: number) => Math.round(X(x));
  const TY = (y: number) => Math.round(Y(y));

  const minTX = Math.max(0, Math.floor(-ox / s));
  const maxTX = Math.min(map.width - 1, Math.floor((width - ox) / s));
  const minTY = Math.max(0, Math.floor(-oy / s));
  const maxTY = Math.min(map.height - 1, Math.floor((height - oy) / s));

  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, width, height);

  // Terrain.
  if (s < DIRECT_TILE_PX) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(terrainCanvas(map), X(0), Y(0), map.width * s, map.height * s);
  } else {
    ctx.fillStyle = COLORS.floor;
    ctx.fillRect(TX(minTX), TY(minTY), TX(maxTX + 1) - TX(minTX), TY(maxTY + 1) - TY(minTY));
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = minTX; x <= maxTX + 1; x++) (ctx.moveTo(TX(x) + 0.5, TY(minTY)), ctx.lineTo(TX(x) + 0.5, TY(maxTY + 1)));
    for (let y = minTY; y <= maxTY + 1; y++) (ctx.moveTo(TX(minTX), TY(y) + 0.5), ctx.lineTo(TX(maxTX + 1), TY(y) + 0.5));
    ctx.stroke();
    for (let ty = minTY; ty <= maxTY; ty++) {
      for (let tx = minTX; tx <= maxTX; tx++) {
        const tile = map.tile(tx, ty);
        if (tile === Tile.Floor) continue;
        const x0 = TX(tx), y0 = TY(ty), w = TX(tx + 1) - x0, h = TY(ty + 1) - y0;
        if (tile === Tile.Wall) {
          ctx.fillStyle = COLORS.wall;
          ctx.fillRect(x0, y0, w, h);
          ctx.fillStyle = COLORS.wallEdge;
          ctx.fillRect(x0, y0, w, Math.max(1, Math.round(h * 0.15)));
        } else {
          ctx.fillStyle = COLORS.cover;
          ctx.fillRect(x0 + w * 0.12, y0 + h * 0.12, w * 0.76, h * 0.76);
        }
      }
    }
  }

  // Fog of war follows the followed bot, or your bot in map view. Off once that bot is dead.
  const viewerId = camera.kind === "follow" ? camera.botId : playerId;
  const viewer = current[viewerId];
  const fog = opts.fog && !!viewer?.alive;
  const visible = new Set<BotId>(fog ? [viewerId, ...(to.seen[viewerId] ?? [])] : current.map((b) => b.id));
  const fogImage = fog && viewer ? fogCanvas(map, viewer.x, viewer.y) : null;
  if (fogImage) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(fogImage, X(0), Y(0), map.width * s, map.height * s);
    ctx.imageSmoothingEnabled = true;
  }

  // The zone, over terrain and fog, under bots and shots.
  const safe = lerpZone(from.zone, to.zone, t);
  drawZone(ctx, from.zone, safe, map, X, Y, s, dpr);

  // Accurate range and vision range around the followed bot.
  if (followed?.alive) {
    ctx.lineWidth = dpr;
    ctx.setLineDash([6 * dpr, 6 * dpr]);
    for (const [radius, color] of [[RIFLE.accurateRange, COLORS.accurate], [VISION_RANGE, COLORS.vision]] as const) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(X(followed.x), Y(followed.y), radius * s, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  // Shots: a streak flies along the firing line, then bursts where it lands.
  const streak = Math.max(STREAK_TILES * s, STREAK_MIN_PX * dpr);
  const impactSize = Math.max(BOT_RADIUS * 1.6 * s, 5 * dpr);
  opts.recentShots.forEach((shots, i) => {
    // Ticks since these shots fired, including the part of a tick between frames.
    const age = opts.recentShots.length - 1 - i + t;
    const travelled = age * BULLET_SPEED;
    for (const shot of shots) {
      if (fog && !visible.has(shot.shooter) && !visible.has(shot.target)) continue;
      const color = bots[shot.shooter]?.color ?? "#fff";
      let ux: number;
      let uy: number;
      let length: number;
      let lands: boolean;
      if (shot.hit) {
        // Home on the target's current position, stopping at its edge.
        const target = current[shot.target];
        const aimX = target?.x ?? shot.to.x;
        const aimY = target?.y ?? shot.to.y;
        const d = Math.hypot(aimX - shot.from.x, aimY - shot.from.y) || 1;
        ux = (aimX - shot.from.x) / d;
        uy = (aimY - shot.from.y) / d;
        length = Math.max(0, d - BOT_RADIUS);
        lands = true;
      } else {
        ({ ux, uy, length, wall: lands } = missPath(map, shot));
      }
      const flying = Math.min(travelled, length);
      if (travelled < length) {
        const hx = X(shot.from.x + ux * flying);
        const hy = Y(shot.from.y + uy * flying);
        // Never longer than the path flown so far, so it leaves the muzzle cleanly.
        const len = Math.min(streak, flying * s);
        const fadeOut = shot.hit || lands ? 1 : Math.min(1, (length - travelled) / (MISS_CARRY * 0.5));
        drawStreak(ctx, hx, hy, ux, uy, len, color, (shot.hit ? 2 : 1.5) * dpr, (shot.hit ? 1 : 0.7) * fadeOut);
      } else if (lands) {
        const p = (travelled - length) / BULLET_SPEED / IMPACT_TICKS;
        if (p < 1) {
          const ix = X(shot.from.x + ux * length);
          const iy = Y(shot.from.y + uy * length);
          drawImpact(ctx, ix, iy, ux, uy, shot.hit ? impactSize : impactSize * 0.7,
            shot.hit ? color : "#b9b2a0", p, shot.shooter * 31 + shot.target);
        }
      }
    }
  });
  ctx.lineCap = "butt";
  ctx.globalAlpha = 1;

  // Bots, kept readable when zoomed out.
  const r = Math.max(BOT_RADIUS * s, 4 * dpr);
  for (const b of current) {
    if (!visible.has(b.id)) continue;
    const color = bots[b.id]?.color ?? "#fff";
    const bx = X(b.x);
    const by = Y(b.y);
    if (!b.alive) {
      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 * dpr;
      ctx.beginPath();
      ctx.moveTo(bx - r, by - r); ctx.lineTo(bx + r, by + r);
      ctx.moveTo(bx + r, by - r); ctx.lineTo(bx - r, by + r);
      ctx.stroke();
      ctx.globalAlpha = 1;
      continue;
    }
    // Firing arc.
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.1;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.arc(bx, by, Math.max(3 * s, r * 4), b.heading - RIFLE.arc, b.heading + RIFLE.arc);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    // Body and front armor.
    ctx.beginPath();
    ctx.arc(bx, by, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#0c0d10";
    ctx.lineWidth = Math.max(1.5 * dpr, r * 0.3);
    ctx.beginPath();
    ctx.arc(bx, by, r * 0.82, b.heading - Math.PI / 4, b.heading + Math.PI / 4);
    ctx.stroke();
    ctx.lineWidth = Math.max(dpr, r * 0.2);
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.lineTo(bx + Math.cos(b.heading) * r, by + Math.sin(b.heading) * r);
    ctx.stroke();
    if (b.id === playerId) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.arc(bx, by, r + 3 * dpr, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Health and shield bars.
    const bw = Math.max(r * 3, 18 * dpr);
    const bh = 3 * dpr;
    const barX = bx - bw / 2;
    const barY = by - r - 3 * bh;
    ctx.fillStyle = "#000a";
    ctx.fillRect(barX, barY, bw, 2 * bh);
    ctx.fillStyle = b.health > 40 ? "#66bb6a" : "#ef5350";
    ctx.fillRect(barX, barY + bh, (bw * b.health) / MAX_HEALTH, bh);
    ctx.fillStyle = "#4fc3f7";
    ctx.fillRect(barX, barY, (bw * b.shield) / MAX_SHIELD, bh * 0.85);
  }

  // Minimap, unless the whole map is already on screen.
  const minimap = camera.kind === "map" ? null : drawMinimap(ctx, opts, current, visible, fogImage, safe, {
    x0: -ox / s, y0: -oy / s, x1: (width - ox) / s, y1: (height - oy) / s,
  });
  return {
    cx, cy, scale: s, minimap, botRadius: r,
    bots: current.filter((b) => b.alive && visible.has(b.id)).map((b) => ({ id: b.id, x: b.x, y: b.y })),
  };
}

function drawMinimap(
  ctx: CanvasRenderingContext2D,
  opts: DrawOptions,
  current: readonly BotFrame[],
  visible: ReadonlySet<BotId>,
  fogImage: HTMLCanvasElement | null,
  safe: Circle,
  view: { x0: number; y0: number; x1: number; y1: number },
): { x: number; y: number; k: number } {
  const { map, bots, dpr } = opts;
  const size = Math.round(Math.min(220 * dpr, Math.min(ctx.canvas.width, ctx.canvas.height) * 0.3));
  const mx = 10 * dpr;
  const my = 10 * dpr;
  const k = size / Math.max(map.width, map.height);
  ctx.globalAlpha = 0.92;
  ctx.drawImage(terrainCanvas(map), mx, my, map.width * k, map.height * k);
  if (fogImage) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(fogImage, mx, my, map.width * k, map.height * k);
    ctx.imageSmoothingEnabled = true;
  }
  ctx.globalAlpha = 1;
  drawZone(ctx, opts.from.zone, safe, map, (x) => mx + x * k, (y) => my + y * k, k, dpr / 2);
  ctx.strokeStyle = "#5d6675";
  ctx.lineWidth = dpr;
  ctx.strokeRect(mx - 0.5, my - 0.5, map.width * k + 1, map.height * k + 1);
  // The part of the map on screen.
  ctx.strokeStyle = "rgba(255, 255, 255, 0.6)";
  const vx0 = Math.max(0, view.x0), vy0 = Math.max(0, view.y0);
  const vx1 = Math.min(map.width, view.x1), vy1 = Math.min(map.height, view.y1);
  ctx.strokeRect(mx + vx0 * k, my + vy0 * k, (vx1 - vx0) * k, (vy1 - vy0) * k);
  for (const b of current) {
    if (!visible.has(b.id) || !b.alive) continue;
    ctx.fillStyle = bots[b.id]?.color ?? "#fff";
    ctx.beginPath();
    ctx.arc(mx + b.x * k, my + b.y * k, (b.id === opts.playerId ? 3 : 2.2) * dpr, 0, Math.PI * 2);
    ctx.fill();
  }
  return { x: mx, y: my, k };
}

import {
  angleDiff, BOT_RADIUS, hasLineOfSight, MAX_HEALTH, MAX_SHIELD, RIFLE, Tile, VISION_RANGE,
  type BotFrame, type BotId, type Frame, type GameMap, type ShotFrame,
} from "@roboscript/engine";
import type { BotInfo } from "./match";

/** What the camera looks at. */
export type Camera =
  | { readonly kind: "follow"; readonly botId: BotId }
  | { readonly kind: "map" };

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
  /** Show only what the followed bot (or your bot, in map view) can see. */
  readonly fog: boolean;
}

const COLORS = {
  background: "#14161a",
  floor: "#1e2228",
  grid: "#23282f",
  wall: "#4a5260",
  wallEdge: "#5d6675",
  cover: "#7a6343",
  fog: "rgba(8, 9, 11, 0.62)",
  vision: "rgba(255, 255, 255, 0.12)",
};

let fogCache: { key: string; mask: Uint8Array } | null = null;

/** Which tiles a bot at (x, y) can see: tile-center line of sight within vision range. */
function visibleTiles(map: GameMap, x: number, y: number): Uint8Array {
  const key = `${map.name}:${x.toFixed(1)}:${y.toFixed(1)}`;
  if (fogCache?.key === key) return fogCache.mask;
  const mask = new Uint8Array(map.width * map.height);
  const from = { x, y };
  const x0 = Math.max(0, Math.floor(x - VISION_RANGE));
  const x1 = Math.min(map.width - 1, Math.floor(x + VISION_RANGE));
  const y0 = Math.max(0, Math.floor(y - VISION_RANGE));
  const y1 = Math.min(map.height - 1, Math.floor(y + VISION_RANGE));
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const c = { x: tx + 0.5, y: ty + 0.5 };
      if (Math.hypot(c.x - x, c.y - y) > VISION_RANGE) continue;
      if (map.tile(tx, ty) === Tile.Wall) {
        // Walls are visible if any of their faces is.
        mask[ty * map.width + tx] = [[-0.5, 0], [0.5, 0], [0, -0.5], [0, 0.5]].some(([dx, dy]) =>
          hasLineOfSight(map, from, { x: c.x + dx! * 1.02, y: c.y + dy! * 1.02 })) ? 1 : 0;
      } else if (hasLineOfSight(map, from, c)) {
        mask[ty * map.width + tx] = 1;
      }
    }
  }
  fogCache = { key, mask };
  return mask;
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

/** Draw one interpolated frame of the arena. */
export function drawArena(ctx: CanvasRenderingContext2D, opts: DrawOptions): void {
  const { map, from, to, t, bots, playerId, camera } = opts;
  const { width, height } = ctx.canvas;
  const current = from.bots.map((b) => lerpBot(b, to.bots[b.id], t));

  // Camera: follow a bot with its vision range filling the shorter side, or fit the whole map.
  const followed = camera.kind === "follow" ? current[camera.botId] : undefined;
  let s: number;
  let cx: number;
  let cy: number;
  if (followed) {
    s = Math.min(width, height) / (2 * VISION_RANGE + 2);
    cx = followed.x;
    cy = followed.y;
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

  // Visible tile range.
  const minTX = Math.max(0, Math.floor(-ox / s));
  const maxTX = Math.min(map.width - 1, Math.floor((width - ox) / s));
  const minTY = Math.max(0, Math.floor(-oy / s));
  const maxTY = Math.min(map.height - 1, Math.floor((height - oy) / s));

  ctx.fillStyle = COLORS.background;
  ctx.fillRect(0, 0, width, height);

  // Terrain.
  ctx.fillStyle = COLORS.floor;
  ctx.fillRect(TX(0), TY(0), TX(map.width) - TX(0), TY(map.height) - TY(0));
  if (s >= 6) {
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = minTX; x <= maxTX + 1; x++) (ctx.moveTo(TX(x) + 0.5, TY(minTY)), ctx.lineTo(TX(x) + 0.5, TY(maxTY + 1)));
    for (let y = minTY; y <= maxTY + 1; y++) (ctx.moveTo(TX(minTX), TY(y) + 0.5), ctx.lineTo(TX(maxTX + 1), TY(y) + 0.5));
    ctx.stroke();
  }
  for (let ty = minTY; ty <= maxTY; ty++) {
    for (let tx = minTX; tx <= maxTX; tx++) {
      const tile = map.tile(tx, ty);
      const x0 = TX(tx), y0 = TY(ty), w = TX(tx + 1) - x0, h = TY(ty + 1) - y0;
      if (tile === Tile.Wall) {
        ctx.fillStyle = COLORS.wall;
        ctx.fillRect(x0, y0, w, h);
        ctx.fillStyle = COLORS.wallEdge;
        ctx.fillRect(x0, y0, w, Math.max(1, Math.round(h * 0.15)));
      } else if (tile === Tile.Cover) {
        ctx.fillStyle = COLORS.cover;
        ctx.fillRect(x0 + w * 0.12, y0 + h * 0.12, w * 0.76, h * 0.76);
      }
    }
  }

  // Fog of war follows the followed bot, or your bot in map view. Off once that bot is dead.
  const viewerId = followed ? (camera as { botId: BotId }).botId : playerId;
  const viewer = current[viewerId];
  const fog = opts.fog && !!viewer?.alive;
  const visible = new Set<BotId>(fog ? [viewerId, ...(to.seen[viewerId] ?? [])] : current.map((b) => b.id));
  if (fog && viewer) {
    const mask = visibleTiles(map, viewer.x, viewer.y);
    ctx.fillStyle = COLORS.fog;
    for (let ty = minTY; ty <= maxTY; ty++) {
      for (let tx = minTX; tx <= maxTX; tx++) {
        if (!mask[ty * map.width + tx]) ctx.fillRect(TX(tx), TY(ty), TX(tx + 1) - TX(tx), TY(ty + 1) - TY(ty));
      }
    }
  }

  // Vision range around the followed bot.
  if (followed?.alive) {
    ctx.strokeStyle = COLORS.vision;
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 6]);
    ctx.beginPath();
    ctx.arc(X(followed.x), Y(followed.y), VISION_RANGE * s, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Shots, fading over the last few frames.
  opts.recentShots.forEach((shots, i) => {
    const age = opts.recentShots.length - 1 - i;
    const alpha = 1 - age / opts.recentShots.length;
    for (const shot of shots) {
      if (fog && !visible.has(shot.shooter) && !visible.has(shot.target)) continue;
      const color = bots[shot.shooter]?.color ?? "#fff";
      ctx.globalAlpha = alpha * (shot.hit ? 0.95 : 0.5);
      ctx.strokeStyle = color;
      ctx.lineWidth = shot.hit ? 2 : 1;
      ctx.setLineDash(shot.hit ? [] : [4, 4]);
      ctx.beginPath();
      ctx.moveTo(X(shot.from.x), Y(shot.from.y));
      // Misses are drawn slightly wide of the target.
      const off = shot.hit ? 0 : BOT_RADIUS * 1.6 * ((shot.shooter + shot.target) % 2 ? 1 : -1);
      const dx = shot.to.x - shot.from.x;
      const dy = shot.to.y - shot.from.y;
      const len = Math.hypot(dx, dy) || 1;
      ctx.lineTo(X(shot.to.x + (-dy / len) * off), Y(shot.to.y + (dx / len) * off));
      ctx.stroke();
    }
  });
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // Bots.
  // Keep bots readable when zoomed out.
  const r = Math.max(BOT_RADIUS * s, 4);
  for (const b of current) {
    if (!visible.has(b.id)) continue;
    const info = bots[b.id];
    const color = info?.color ?? "#fff";
    const cx = X(b.x);
    const cy = Y(b.y);
    if (!b.alive) {
      ctx.globalAlpha = 0.45;
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - r, cy - r); ctx.lineTo(cx + r, cy + r);
      ctx.moveTo(cx + r, cy - r); ctx.lineTo(cx - r, cy + r);
      ctx.stroke();
      ctx.globalAlpha = 1;
      continue;
    }
    // Firing arc.
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.08;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, Math.min(RIFLE.range, 3) * s, b.heading - RIFLE.arc, b.heading + RIFLE.arc);
    ctx.closePath();
    ctx.fill();
    ctx.globalAlpha = 1;
    // Body and front armor.
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#0c0d10";
    ctx.lineWidth = Math.max(1.5, s * 0.12);
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.82, b.heading - Math.PI / 4, b.heading + Math.PI / 4);
    ctx.stroke();
    // Heading.
    ctx.strokeStyle = "#0c0d10";
    ctx.lineWidth = Math.max(1, s * 0.08);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(b.heading) * r, cy + Math.sin(b.heading) * r);
    ctx.stroke();
    if (b.id === playerId) {
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, r + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Health and shield bars.
    const bw = Math.max(s * 1.2, 18);
    const bx = cx - bw / 2;
    const by = cy - r - 9;
    ctx.fillStyle = "#000a";
    ctx.fillRect(bx, by, bw, 6);
    ctx.fillStyle = b.health > 40 ? "#66bb6a" : "#ef5350";
    ctx.fillRect(bx, by + 3, (bw * b.health) / MAX_HEALTH, 3);
    ctx.fillStyle = "#4fc3f7";
    ctx.fillRect(bx, by, (bw * b.shield) / MAX_SHIELD, 2.5);
  }
}

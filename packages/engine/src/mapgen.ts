import { GameMap, Tile, type MapData } from "./map.js";
import type { Vec2 } from "./math.js";
import { hashSeed, Rng } from "./rng.js";
import { isSeen } from "./visibility.js";

/** Knobs for the procedural map generator. Counts are per quadrant, before mirroring. */
export interface MapGenOptions {
  readonly name: string;
  readonly seed: number;
  /** Width and height in tiles (even). */
  readonly size?: number;
  /** Walled buildings with doorways. */
  readonly buildings?: number;
  /** Building side lengths, inclusive range. */
  readonly buildingSize?: readonly [number, number];
  /** Free-standing wall segments, some with gaps or an L. */
  readonly walls?: number;
  /** Solid wall blocks (rocks, containers). */
  readonly blocks?: number;
  /** Small clusters of cover. */
  readonly cover?: number;
  /** Distance of the spawn ring from the center, as a fraction of half the map size. */
  readonly spawnRing?: number;
}

const DEFAULTS = {
  size: 384,
  buildings: 18,
  buildingSize: [8, 20] as readonly [number, number],
  walls: 40,
  blocks: 30,
  cover: 260,
  spawnRing: 0.85,
};

/** Clear radius around each spawn, in tiles. */
const SPAWN_CLEAR = 5;
const MAX_ATTEMPTS = 50;

/**
 * Generate a fair map: one quadrant of buildings, walls, blocks and cover is drawn,
 * made symmetric along its diagonal, then mirrored four ways, so every spawn sees
 * equivalent terrain. Twelve spawns sit on a ring around the center. Floor that can't
 * be reached is filled in. Attempts are retried (deterministically) until no spawn
 * can see another.
 */
export function generateMap(options: MapGenOptions): MapData {
  const o = { ...DEFAULTS, ...options };
  if (o.size % 2 !== 0) throw new Error("map size must be even");
  let last: MapData | null = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const data = attemptMap(o, new Rng(hashSeed(o.seed, "mapgen", attempt)));
    if (mapProblems(data).length === 0) return data;
    last = data;
  }
  throw new Error(`map "${o.name}": no valid layout in ${MAX_ATTEMPTS} attempts (${mapProblems(last!).join("; ")})`);
}

/** Problems that make a map unfair or broken. Empty if the map is fine. */
export function mapProblems(data: MapData): string[] {
  const map = new GameMap(data);
  const problems: string[] = [];
  const reach = floodFill(map, data.spawns[0]!);
  for (const s of data.spawns) {
    if (!reach[Math.floor(s.y) * map.width + Math.floor(s.x)]) problems.push(`spawn (${s.x}, ${s.y}) is unreachable`);
  }
  for (let i = 0; i < data.spawns.length; i++) {
    for (let j = i + 1; j < data.spawns.length; j++) {
      const a = data.spawns[i]!;
      const b = data.spawns[j]!;
      if (isSeen(map, a, b)) problems.push(`spawns (${a.x}, ${a.y}) and (${b.x}, ${b.y}) can see each other`);
    }
  }
  return problems;
}

/** Floor tiles reachable from `from` (4-connected, matching pathfinding without corner cutting). */
export function floodFill(map: GameMap, from: Vec2): Uint8Array {
  const W = map.width;
  const seen = new Uint8Array(W * map.height);
  const stack = [Math.floor(from.y) * W + Math.floor(from.x)];
  while (stack.length > 0) {
    const i = stack.pop()!;
    if (seen[i]) continue;
    const x = i % W;
    const y = (i - x) / W;
    if (!map.isWalkable(x, y)) continue;
    seen[i] = 1;
    if (x > 0) stack.push(i - 1);
    if (x < W - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - W);
    if (y < map.height - 1) stack.push(i + W);
  }
  return seen;
}

type Opts = typeof DEFAULTS & { readonly name: string; readonly seed: number };

function attemptMap(o: Opts, rng: Rng): MapData {
  const N = o.size;
  const H = N / 2;
  const q = new Uint8Array(H * H); // the top-left quadrant, Tile values
  const used = new Uint8Array(H * H); // footprints of placed features, to keep them apart
  const at = (x: number, y: number) => y * H + x;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < H && y < H;
  const range = (lo: number, hi: number) => lo + rng.int(hi - lo + 1);

  // Spawns in this quadrant, relative to the map center: one on the diagonal and a
  // mirrored pair 15° off the axes. Mirroring gives 4 + 8 = 12 spawns.
  const R = o.spawnRing * H;
  const local: [number, number][] = [];
  const add = (angleDeg: number) => {
    const a = (angleDeg * Math.PI) / 180;
    local.push([Math.floor(H - R * Math.cos(a)), Math.floor(H - R * Math.sin(a))]);
  };
  add(45);
  add(15);
  // Keep features away from spawns (and their transposes, since the diagonal is mirrored).
  const nearSpawn = (x: number, y: number, margin: number) =>
    local.some(([sx, sy]) =>
      Math.hypot(x - sx, y - sy) < SPAWN_CLEAR + margin || Math.hypot(y - sx, x - sy) < SPAWN_CLEAR + margin);

  const free = (x0: number, y0: number, x1: number, y1: number, margin: number) => {
    for (let y = y0 - margin; y <= y1 + margin; y++) {
      for (let x = x0 - margin; x <= x1 + margin; x++) {
        if (!inside(x, y)) continue;
        if (used[at(x, y)]) return false;
      }
    }
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (nearSpawn(x, y, margin)) return false;
    return true;
  };
  const claim = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (inside(x, y)) used[at(x, y)] = 1;
  };
  const set = (x: number, y: number, t: Tile) => {
    if (inside(x, y)) q[at(x, y)] = t;
  };
  const rect = (x0: number, y0: number, x1: number, y1: number, t: Tile) => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) set(x, y, t);
  };

  // Buildings: walled rooms with doorways, sometimes a partition, and cover inside.
  for (let n = 0, tries = 0; n < o.buildings && tries < o.buildings * 40; tries++) {
    const w = range(o.buildingSize[0], o.buildingSize[1]);
    const h = range(o.buildingSize[0], o.buildingSize[1]);
    const x0 = range(3, H - 2 - w);
    const y0 = range(3, H - 2 - h);
    const x1 = x0 + w - 1;
    const y1 = y0 + h - 1;
    if (!free(x0, y0, x1, y1, 4)) continue;
    n++;
    claim(x0, y0, x1, y1);
    rect(x0, y0, x1, y0, Tile.Wall);
    rect(x0, y1, x1, y1, Tile.Wall);
    rect(x0, y0, x0, y1, Tile.Wall);
    rect(x1, y0, x1, y1, Tile.Wall);
    const sides = [0, 1, 2, 3].filter(() => rng.next() < 0.6);
    while (sides.length < 2) {
      const s = rng.int(4);
      if (!sides.includes(s)) sides.push(s);
    }
    for (const side of sides) {
      const dw = range(2, 3);
      const horizontal = side < 2;
      const len = horizontal ? w : h;
      const p = range(2, len - 3 - dw);
      for (let k = 0; k < dw; k++) {
        if (side === 0) set(x0 + p + k, y0, Tile.Floor);
        if (side === 1) set(x0 + p + k, y1, Tile.Floor);
        if (side === 2) set(x0, y0 + p + k, Tile.Floor);
        if (side === 3) set(x1, y0 + p + k, Tile.Floor);
      }
    }
    if (w >= 12 && h >= 12 && rng.next() < 0.5) {
      // Partition across the longer side, with a gap.
      if (w >= h) {
        const px = range(x0 + 4, x1 - 4);
        rect(px, y0, px, y1, Tile.Wall);
        const g = range(y0 + 2, y1 - 4);
        rect(px, g, px, g + 1, Tile.Floor);
      } else {
        const py = range(y0 + 4, y1 - 4);
        rect(x0, py, x1, py, Tile.Wall);
        const g = range(x0 + 2, x1 - 4);
        rect(g, py, g + 1, py, Tile.Floor);
      }
    }
    for (let c = range(1, 3); c > 0; c--) {
      const cx = range(x0 + 2, x1 - 3);
      const cy = range(y0 + 2, y1 - 3);
      if (q[at(cx, cy)] === Tile.Floor && q[at(cx + 1, cy)] === Tile.Floor) rect(cx, cy, cx + 1, cy, Tile.Cover);
    }
  }

  // Free-standing walls: straight, with a gap, or L-shaped.
  for (let n = 0, tries = 0; n < o.walls && tries < o.walls * 40; tries++) {
    const len = range(8, 28);
    const horizontal = rng.next() < 0.5;
    const x0 = range(2, H - 1 - (horizontal ? len : 1));
    const y0 = range(2, H - 1 - (horizontal ? 1 : len));
    const x1 = horizontal ? x0 + len - 1 : x0;
    const y1 = horizontal ? y0 : y0 + len - 1;
    if (!free(x0, y0, x1, y1, 3)) continue;
    n++;
    claim(x0, y0, x1, y1);
    rect(x0, y0, x1, y1, Tile.Wall);
    const shape = rng.next();
    if (shape < 0.35 && len >= 12) {
      const g = range(4, len - 6);
      if (horizontal) rect(x0 + g, y0, x0 + g + 1, y0, Tile.Floor);
      else rect(x0, y0 + g, x0, y0 + g + 1, Tile.Floor);
    } else if (shape < 0.65) {
      const arm = range(4, 10);
      const ax0 = horizontal ? x1 : x1;
      const ay0 = horizontal ? y1 : y1;
      const ax1 = horizontal ? x1 : Math.min(H - 2, x1 + arm);
      const ay1 = horizontal ? Math.min(H - 2, y1 + arm) : y1;
      if (free(ax0, ay0 + (horizontal ? 1 : 0), ax1, ay1, 2)) {
        claim(ax0, ay0, ax1, ay1);
        rect(ax0, ay0, ax1, ay1, Tile.Wall);
      }
    }
  }

  // Solid blocks.
  for (let n = 0, tries = 0; n < o.blocks && tries < o.blocks * 40; tries++) {
    const w = range(2, 6);
    const h = range(2, 6);
    const x0 = range(2, H - 1 - w);
    const y0 = range(2, H - 1 - h);
    if (!free(x0, y0, x0 + w - 1, y0 + h - 1, 3)) continue;
    n++;
    claim(x0, y0, x0 + w - 1, y0 + h - 1);
    rect(x0, y0, x0 + w - 1, y0 + h - 1, Tile.Wall);
  }

  // Cover clusters in the open.
  const shapes: [number, number][] = [[1, 2], [2, 1], [2, 2], [1, 3], [3, 1], [1, 1]];
  for (let n = 0, tries = 0; n < o.cover && tries < o.cover * 20; tries++) {
    const [w, h] = shapes[rng.int(shapes.length)]!;
    const x0 = range(2, H - 1 - w);
    const y0 = range(2, H - 1 - h);
    if (!free(x0, y0, x0 + w - 1, y0 + h - 1, 2)) continue;
    n++;
    claim(x0, y0, x0 + w - 1, y0 + h - 1);
    rect(x0, y0, x0 + w - 1, y0 + h - 1, Tile.Cover);
  }

  // Outer border.
  rect(0, 0, H - 1, 0, Tile.Wall);
  rect(0, 0, 0, H - 1, Tile.Wall);

  // Symmetric along the diagonal: each pair takes the stronger tile.
  const strength = (t: number) => (t === Tile.Wall ? 2 : t === Tile.Cover ? 1 : 0);
  for (let y = 0; y < H; y++) {
    for (let x = y + 1; x < H; x++) {
      const a = q[at(x, y)]!;
      const b = q[at(y, x)]!;
      const t = strength(a) >= strength(b) ? a : b;
      q[at(x, y)] = t;
      q[at(y, x)] = t;
    }
  }

  // Mirror four ways.
  const tiles = new Array<Tile>(N * N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < H; x++) {
      const t = q[at(x, y)]! as Tile;
      tiles[y * N + x] = t;
      tiles[y * N + (N - 1 - x)] = t;
      tiles[(N - 1 - y) * N + x] = t;
      tiles[(N - 1 - y) * N + (N - 1 - x)] = t;
    }
  }

  const points = new Set<string>();
  for (const [lx, ly] of local) {
    for (const [x, y] of [[lx, ly], [ly, lx]] as const) {
      for (const [mx, my] of [[x, y], [N - 1 - x, y], [x, N - 1 - y], [N - 1 - x, N - 1 - y]] as const) {
        points.add(`${mx},${my}`);
      }
    }
  }
  const spawns: Vec2[] = [...points].map((p) => {
    const [x, y] = p.split(",").map(Number) as [number, number];
    return { x: x + 0.5, y: y + 0.5 };
  });

  // Fill floor that can't be reached from the first spawn.
  const data: MapData = { name: o.name, width: N, height: N, tiles, spawns };
  const reach = floodFill(new GameMap(data), spawns[0]!);
  for (let i = 0; i < tiles.length; i++) if (tiles[i] === Tile.Floor && !reach[i]) tiles[i] = Tile.Wall;
  return data;
}

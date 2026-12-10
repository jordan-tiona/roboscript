import { GameMap, Tile, type MapData } from "./map.js";
import type { Vec2 } from "./math.js";
import { hashSeed, Rng } from "./rng.js";
import { isSeen } from "./visibility.js";

/** Knobs for the procedural map generator. Counts are for the whole map. */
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
  /** Wall segment lengths, inclusive range. */
  readonly wallLength?: readonly [number, number];
  /** Solid rectangular wall blocks (containers, pillars). */
  readonly blocks?: number;
  /** Block side lengths, inclusive range. */
  readonly blockSize?: readonly [number, number];
  /** Organic rock formations: overlapping discs of wall, with rubble (cover) around them. */
  readonly rocks?: number;
  /** Radius of each disc in a rock formation, inclusive range. */
  readonly rockSize?: readonly [number, number];
  /**
   * Lay the map out as a city grid: square blocks separated by streets, each block a
   * building, a pair of buildings, a plaza with cover, or a yard with rocks. Placed before
   * everything else, so other features land in the streets.
   */
  readonly streets?: { readonly block: number; readonly street: number };
  /**
   * Short walls on both sides of every spawn, across the line to its neighbours on the
   * ring, so open maps still start every bot out of sight.
   */
  readonly spawnWalls?: boolean;
  /** Small clusters of cover. */
  readonly cover?: number;
  /** Distance of the spawn ring from the center, as a fraction of half the map size. */
  readonly spawnRing?: number;
  /**
   * Share of the map left as open ground between patches of features: no buildings,
   * walls, rocks or blocks there, and only a quarter of the usual cover. 0 spreads
   * features evenly.
   */
  readonly openGround?: number;
  /** Size of the patches and open areas, in tiles, roughly. */
  readonly patchSize?: number;
}

const DEFAULTS = {
  size: 384,
  buildings: 144,
  buildingSize: [8, 20] as readonly [number, number],
  walls: 320,
  wallLength: [8, 28] as readonly [number, number],
  blocks: 240,
  blockSize: [2, 6] as readonly [number, number],
  rocks: 0,
  rockSize: [3, 7] as readonly [number, number],
  streets: null as { readonly block: number; readonly street: number } | null,
  spawnWalls: false,
  cover: 2080,
  spawnRing: 0.85,
  openGround: 0.3,
  patchSize: 64,
};

/** Clear radius around each spawn, in tiles. */
const SPAWN_CLEAR = 5;
const SPAWN_COUNT = 12;
const MAX_ATTEMPTS = 50;

/**
 * Generate a map: buildings, walls, rocks, blocks and cover scattered over the whole map,
 * with no symmetry, so some spawns start better placed than others. Spawns are shuffled
 * every match, which evens that out over many matches. Twelve spawns sit on a ring around
 * the center, at a random rotation and slightly jittered. Floor that can't be reached is
 * filled in. Attempts are retried (deterministically) until no spawn can see another.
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

type Opts = Omit<typeof DEFAULTS, "streets"> & {
  readonly name: string;
  readonly seed: number;
  readonly streets: { readonly block: number; readonly street: number } | null;
};

function attemptMap(o: Opts, rng: Rng): MapData {
  const N = o.size;
  const C = N / 2;
  const q = new Uint8Array(N * N); // Tile values
  const used = new Uint8Array(N * N); // footprints of placed features, to keep them apart
  const at = (x: number, y: number) => y * N + x;
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < N && y < N;
  const range = (lo: number, hi: number) => lo + rng.int(hi - lo + 1);

  // Spawns: a ring around the center at a random rotation, each nudged a little in angle
  // and distance so no two maps start the same way.
  const R = o.spawnRing * C;
  const turn = rng.next() * 2 * Math.PI;
  const local: [number, number][] = [];
  for (let k = 0; k < SPAWN_COUNT; k++) {
    const a = turn + ((k + (rng.next() - 0.5) * 0.4) * 2 * Math.PI) / SPAWN_COUNT;
    const r = R * (0.95 + rng.next() * 0.1);
    local.push([Math.floor(C + r * Math.cos(a)), Math.floor(C + r * Math.sin(a))]);
  }
  const nearSpawn = (x: number, y: number, margin: number) =>
    local.some(([sx, sy]) => Math.hypot(x - sx, y - sy) < SPAWN_CLEAR + margin);

  // Smooth value noise on a coarse grid: where features gather and where the ground is open.
  const cells = Math.max(1, Math.round(N / o.patchSize));
  const grid = Array.from({ length: (cells + 1) ** 2 }, () => rng.next());
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const density = (x: number, y: number) => {
    const gx = (x / N) * cells;
    const gy = (y / N) * cells;
    const ix = Math.min(cells - 1, Math.floor(gx));
    const iy = Math.min(cells - 1, Math.floor(gy));
    const tx = smooth(gx - ix);
    const ty = smooth(gy - iy);
    const g = (i: number, j: number) => grid[j * (cells + 1) + i]!;
    const top = g(ix, iy) + (g(ix + 1, iy) - g(ix, iy)) * tx;
    const bottom = g(ix, iy + 1) + (g(ix + 1, iy + 1) - g(ix, iy + 1)) * tx;
    return smooth(top + (bottom - top) * ty);
  };
  // The density below which ground is open, so that `openGround` of the map is.
  const samples: number[] = [];
  for (let y = 0; y < N; y += 4) for (let x = 0; x < N; x += 4) samples.push(density(x, y));
  samples.sort((a, b) => a - b);
  const threshold = o.openGround > 0 ? samples[Math.floor(o.openGround * (samples.length - 1))]! : -1;
  /** Whether a feature may go at (x, y): only in a patch, not on open ground. */
  const dense = (x: number, y: number) => density(x, y) > threshold;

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

  /** A walled room with doorways on at least two sides, sometimes a partition, and cover inside. */
  const building = (x0: number, y0: number, x1: number, y1: number) => {
    const w = x1 - x0 + 1;
    const h = y1 - y0 + 1;
    claim(x0, y0, x1, y1);
    rect(x0, y0, x1, y0, Tile.Wall);
    rect(x0, y1, x1, y1, Tile.Wall);
    rect(x0, y0, x0, y1, Tile.Wall);
    rect(x1, y0, x1, y1, Tile.Wall);
    const door = (side: number, p: number, dw: number) => {
      for (let k = 0; k < dw; k++) {
        if (side === 0) set(x0 + p + k, y0, Tile.Floor);
        if (side === 1) set(x0 + p + k, y1, Tile.Floor);
        if (side === 2) set(x0, y0 + p + k, Tile.Floor);
        if (side === 3) set(x1, y0 + p + k, Tile.Floor);
      }
    };
    const sides = [0, 1, 2, 3].filter(() => rng.next() < 0.6);
    while (sides.length < 2) {
      const s = rng.int(4);
      if (!sides.includes(s)) sides.push(s);
    }
    for (const side of sides) {
      const dw = range(2, 3);
      const len = side < 2 ? w : h;
      door(side, range(2, len - 3 - dw), dw);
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
  };

  /** Overlapping discs of wall around a short random walk, with rubble around the edge. */
  const rock = (x: number, y: number, maxTiles: number): boolean => {
    const discs: [number, number, number][] = [];
    let cx = x;
    let cy = y;
    for (let k = range(2, 5); k > 0; k--) {
      const r = range(o.rockSize[0], o.rockSize[1]);
      discs.push([cx, cy, r]);
      const a = rng.next() * 2 * Math.PI;
      cx = Math.round(cx + Math.cos(a) * r * 0.9);
      cy = Math.round(cy + Math.sin(a) * r * 0.9);
    }
    const x0 = Math.min(...discs.map(([dx, , r]) => dx - r));
    const y0 = Math.min(...discs.map(([, dy, r]) => dy - r));
    const x1 = Math.max(...discs.map(([dx, , r]) => dx + r));
    const y1 = Math.max(...discs.map(([, dy, r]) => dy + r));
    if (x0 < 2 || y0 < 2 || x1 > N - 3 || y1 > N - 3 || x1 - x0 + 1 > maxTiles || y1 - y0 + 1 > maxTiles) return false;
    if (!free(x0, y0, x1, y1, 3)) return false;
    claim(x0, y0, x1, y1);
    const solid = (px: number, py: number) => discs.some(([dx, dy, r]) => (px - dx) ** 2 + (py - dy) ** 2 <= r * r - 0.5);
    for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) if (solid(px, py)) set(px, py, Tile.Wall);
    for (let py = y0 - 1; py <= y1 + 1; py++) {
      for (let px = x0 - 1; px <= x1 + 1; px++) {
        if (!inside(px, py) || q[at(px, py)] !== Tile.Floor || rng.next() > 0.12) continue;
        if (solid(px - 1, py) || solid(px + 1, py) || solid(px, py - 1) || solid(px, py + 1)) set(px, py, Tile.Cover);
      }
    }
    return true;
  };

  // Spawn walls: across the line to each neighbour on the ring (tangent to it), 1 tile thick
  // with no diagonal gaps.
  if (o.spawnWalls) {
    for (const [sx, sy] of local) {
      const a = Math.atan2(C - sy, C - sx);
      const tx = Math.sin(a);
      const ty = -Math.cos(a);
      for (const side of [-1, 1]) {
        const mx = sx + 0.5 + side * tx * (SPAWN_CLEAR + 2);
        const my = sy + 0.5 + side * ty * (SPAWN_CLEAR + 2);
        let px = -1;
        let py = -1;
        for (let d = -7; d <= 7; d += 0.25) {
          const nx = Math.floor(mx - Math.cos(a) * d);
          const ny = Math.floor(my - Math.sin(a) * d);
          if (px >= 0 && nx !== px && ny !== py) set(nx, py, Tile.Wall); // close the diagonal step
          set(nx, ny, Tile.Wall);
          claim(nx, ny, nx, ny);
          px = nx;
          py = ny;
        }
      }
    }
  }

  // City grid: blocks measured out from the center street, so the map's middle is a crossroads.
  if (o.streets) {
    const { block, street } = o.streets;
    const starts: number[] = [];
    for (let end = C - 1 - Math.floor(street / 2); end - block + 1 >= 3; end -= block + street) {
      starts.push(end - block + 1, N - 1 - end);
    }
    for (const by of starts) {
      for (const bx of starts) {
        const ex = bx + block - 1;
        const ey = by + block - 1;
        // Blocks on open ground are parks: plazas and rock gardens.
        const roll = dense(bx + block / 2, by + block / 2) ? rng.next() : rng.next() * 0.25;
        if (roll < 0.15) {
          // Plaza: a few cover clusters, filled in later by the cover pass.
          continue;
        } else if (roll < 0.25) {
          for (let k = range(1, 3); k > 0; k--) rock(range(bx + 4, ex - 4), range(by + 4, ey - 4), block - 2);
        } else if (roll < 0.45 && block >= 16) {
          // Two buildings with an alley between them, split either way.
          if (rng.next() < 0.5) {
            const cut = range(bx + 6, ex - 7);
            if (free(bx + 1, by + 1, cut - 1, ey - 1, 0)) building(bx + 1, by + 1, cut - 1, ey - 1);
            if (free(cut + 2, by + 1, ex - 1, ey - 1, 0)) building(cut + 2, by + 1, ex - 1, ey - 1);
          } else {
            const cut = range(by + 6, ey - 7);
            if (free(bx + 1, by + 1, ex - 1, cut - 1, 0)) building(bx + 1, by + 1, ex - 1, cut - 1);
            if (free(bx + 1, cut + 2, ex - 1, ey - 1, 0)) building(bx + 1, cut + 2, ex - 1, ey - 1);
          }
        } else if (free(bx + 1, by + 1, ex - 1, ey - 1, 0)) {
          building(bx + 1, by + 1, ex - 1, ey - 1);
        }
      }
    }
  }

  // Buildings.
  for (let n = 0, tries = 0; n < o.buildings && tries < o.buildings * 80; tries++) {
    const w = range(o.buildingSize[0], o.buildingSize[1]);
    const h = range(o.buildingSize[0], o.buildingSize[1]);
    const x0 = range(3, N - 3 - w);
    const y0 = range(3, N - 3 - h);
    if (!dense(x0 + w / 2, y0 + h / 2) || !free(x0, y0, x0 + w - 1, y0 + h - 1, 4)) continue;
    n++;
    building(x0, y0, x0 + w - 1, y0 + h - 1);
  }

  // Rock formations.
  for (let n = 0, tries = 0; n < o.rocks && tries < o.rocks * 80; tries++) {
    const x = range(4, N - 5);
    const y = range(4, N - 5);
    if (dense(x, y) && rock(x, y, Infinity)) n++;
  }

  // Free-standing walls: straight, with a gap, or L-shaped.
  for (let n = 0, tries = 0; n < o.walls && tries < o.walls * 80; tries++) {
    const len = range(o.wallLength[0], o.wallLength[1]);
    const horizontal = rng.next() < 0.5;
    const x0 = range(2, N - 2 - (horizontal ? len : 1));
    const y0 = range(2, N - 2 - (horizontal ? 1 : len));
    const x1 = horizontal ? x0 + len - 1 : x0;
    const y1 = horizontal ? y0 : y0 + len - 1;
    if (!dense((x0 + x1) / 2, (y0 + y1) / 2) || !free(x0, y0, x1, y1, 3)) continue;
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
      const ax1 = horizontal ? x1 : Math.min(N - 3, x1 + arm);
      const ay1 = horizontal ? Math.min(N - 3, y1 + arm) : y1;
      if (free(ax0, ay0 + (horizontal ? 1 : 0), ax1, ay1, 2)) {
        claim(ax0, ay0, ax1, ay1);
        rect(ax0, ay0, ax1, ay1, Tile.Wall);
      }
    }
  }

  // Solid blocks.
  for (let n = 0, tries = 0; n < o.blocks && tries < o.blocks * 80; tries++) {
    const w = range(o.blockSize[0], o.blockSize[1]);
    const h = range(o.blockSize[0], o.blockSize[1]);
    const x0 = range(2, N - 2 - w);
    const y0 = range(2, N - 2 - h);
    if (!dense(x0, y0) || !free(x0, y0, x0 + w - 1, y0 + h - 1, 3)) continue;
    n++;
    claim(x0, y0, x0 + w - 1, y0 + h - 1);
    rect(x0, y0, x0 + w - 1, y0 + h - 1, Tile.Wall);
  }

  // Cover clusters, between the other features. Open ground gets its share of the map at a
  // quarter of the density, and the patches the rest.
  const shapes: [number, number][] = [[1, 2], [2, 1], [2, 2], [1, 3], [3, 1], [1, 1]];
  const quota = [Math.round(o.cover * o.openGround * 0.25), Math.round(o.cover * (1 - o.openGround))];
  const placed = [0, 0];
  for (let tries = 0; placed[0]! + placed[1]! < quota[0]! + quota[1]! && tries < o.cover * 40; tries++) {
    const [w, h] = shapes[rng.int(shapes.length)]!;
    const x0 = range(2, N - 2 - w);
    const y0 = range(2, N - 2 - h);
    const k = density(x0, y0) > threshold ? 1 : 0;
    if (placed[k]! >= quota[k]! || !free(x0, y0, x0 + w - 1, y0 + h - 1, 2)) continue;
    placed[k]!++;
    claim(x0, y0, x0 + w - 1, y0 + h - 1);
    rect(x0, y0, x0 + w - 1, y0 + h - 1, Tile.Cover);
  }

  // Outer border.
  rect(0, 0, N - 1, 0, Tile.Wall);
  rect(0, N - 1, N - 1, N - 1, Tile.Wall);
  rect(0, 0, 0, N - 1, Tile.Wall);
  rect(N - 1, 0, N - 1, N - 1, Tile.Wall);

  const tiles = Array.from(q) as Tile[];
  const spawns: Vec2[] = local.map(([x, y]) => ({ x: x + 0.5, y: y + 0.5 }));

  // Fill floor that can't be reached from the first spawn.
  const data: MapData = { name: o.name, width: N, height: N, tiles, spawns };
  const reach = floodFill(new GameMap(data), spawns[0]!);
  for (let i = 0; i < tiles.length; i++) if (tiles[i] === Tile.Floor && !reach[i]) tiles[i] = Tile.Wall;
  return data;
}

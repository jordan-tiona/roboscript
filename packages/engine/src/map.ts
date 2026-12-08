import type { Vec2 } from "./math.js";

export const Tile = {
  Floor: 0,
  Wall: 1,
  Cover: 2,
} as const;
export type Tile = (typeof Tile)[keyof typeof Tile];

/** Plain, serializable map data. Sent to bot workers as-is. */
export interface MapData {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  /** Row-major tiles, length width * height. */
  readonly tiles: readonly Tile[];
  /** Spawn points at tile centers. */
  readonly spawns: readonly Vec2[];
}

/**
 * Parse a text map. One character per tile:
 *   `.` floor   `#` wall   `+` cover   `S` spawn (floor)
 * Blank lines and surrounding whitespace are ignored.
 */
export function parseMap(name: string, text: string): MapData {
  const rows = text
    .split("\n")
    .map((r) => r.trim())
    .filter((r) => r.length > 0);
  const height = rows.length;
  const width = rows[0]?.length ?? 0;
  if (width === 0) throw new Error(`Map "${name}" is empty`);

  const tiles: Tile[] = [];
  const spawns: Vec2[] = [];
  rows.forEach((row, y) => {
    if (row.length !== width) throw new Error(`Map "${name}" row ${y} has length ${row.length}, expected ${width}`);
    for (let x = 0; x < width; x++) {
      const ch = row[x];
      switch (ch) {
        case ".": tiles.push(Tile.Floor); break;
        case "#": tiles.push(Tile.Wall); break;
        case "+": tiles.push(Tile.Cover); break;
        case "S": tiles.push(Tile.Floor); spawns.push({ x: x + 0.5, y: y + 0.5 }); break;
        default: throw new Error(`Map "${name}" has unknown tile "${ch}" at ${x},${y}`);
      }
    }
  });
  return { name, width, height, tiles, spawns };
}

/** Read-only view over map data with lookups. Out-of-bounds counts as wall. */
export class GameMap {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly spawns: readonly Vec2[];
  private readonly tiles: readonly Tile[];

  constructor(readonly data: MapData) {
    this.name = data.name;
    this.width = data.width;
    this.height = data.height;
    this.spawns = data.spawns;
    this.tiles = data.tiles;
  }

  /** Tile at integer tile coordinates. Out of bounds is a wall. */
  tile(tx: number, ty: number): Tile {
    if (tx < 0 || ty < 0 || tx >= this.width || ty >= this.height) return Tile.Wall;
    return this.tiles[ty * this.width + tx] ?? Tile.Wall;
  }

  /** Tile containing a world position. */
  tileAt(p: Vec2): Tile {
    return this.tile(Math.floor(p.x), Math.floor(p.y));
  }

  /** True if bots can stand on the tile (floor only). */
  isWalkable(tx: number, ty: number): boolean {
    return this.tile(tx, ty) === Tile.Floor;
  }

  get center(): Vec2 {
    return { x: this.width / 2, y: this.height / 2 };
  }
}

/**
 * Visit each tile a segment passes through, in order (Amanatides–Woo).
 * Stops early if `visit` returns true. Returns true if stopped early.
 */
export function traceTiles(
  x0: number, y0: number, x1: number, y1: number,
  visit: (tx: number, ty: number) => boolean,
): boolean {
  let tx = Math.floor(x0);
  let ty = Math.floor(y0);
  const endX = Math.floor(x1);
  const endY = Math.floor(y1);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Infinity;
  let tMaxX = stepX > 0 ? (tx + 1 - x0) * tDeltaX : stepX < 0 ? (x0 - tx) * tDeltaX : Infinity;
  let tMaxY = stepY > 0 ? (ty + 1 - y0) * tDeltaY : stepY < 0 ? (y0 - ty) * tDeltaY : Infinity;

  if (visit(tx, ty)) return true;
  // Bounded by the number of tile boundaries the segment can cross.
  let steps = Math.abs(endX - tx) + Math.abs(endY - ty);
  while (steps-- > 0) {
    if (tMaxX < tMaxY) {
      tx += stepX;
      tMaxX += tDeltaX;
    } else {
      ty += stepY;
      tMaxY += tDeltaY;
    }
    if (visit(tx, ty)) return true;
  }
  return false;
}

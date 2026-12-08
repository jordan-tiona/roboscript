import { BOT_RADIUS, Tile, traceTiles, type GameMap, type Vec2 } from "@roboscript/engine";

const SQRT2 = Math.SQRT2;

/** Nearest walkable tile to (tx, ty), searching outward. */
function nearestWalkable(map: GameMap, tx: number, ty: number): [number, number] | null {
  if (map.isWalkable(tx, ty)) return [tx, ty];
  for (let r = 1; r < Math.max(map.width, map.height); r++) {
    let best: [number, number] | null = null;
    let bestD = Infinity;
    for (let y = ty - r; y <= ty + r; y++) {
      for (let x = tx - r; x <= tx + r; x++) {
        if (Math.max(Math.abs(x - tx), Math.abs(y - ty)) !== r || !map.isWalkable(x, y)) continue;
        const d = Math.hypot(x - tx, y - ty);
        if (d < bestD) {
          bestD = d;
          best = [x, y];
        }
      }
    }
    if (best) return best;
  }
  return null;
}

/**
 * A* over walkable tiles, 8-connected, no cutting corners past walls.
 * Returns waypoints at tile centers ending at `goal`. If the goal isn't walkable or
 * can't be reached, the path ends at the closest reachable tile instead (`reached`
 * is false). Returns null only if the start itself is enclosed.
 */
export function findPath(map: GameMap, start: Vec2, goal: Vec2): (Vec2[] & { reached?: boolean }) | null {
  const s = nearestWalkable(map, Math.floor(start.x), Math.floor(start.y));
  const g = nearestWalkable(map, Math.floor(goal.x), Math.floor(goal.y));
  if (!s || !g) return null;
  const goalWalkable = map.isWalkable(Math.floor(goal.x), Math.floor(goal.y));
  const W = map.width;
  const idx = (x: number, y: number) => y * W + x;
  const startI = idx(s[0], s[1]);
  let goalI = idx(g[0], g[1]);

  const gScore = new Float64Array(W * map.height).fill(Infinity);
  const came = new Int32Array(W * map.height).fill(-1);
  const closed = new Uint8Array(W * map.height);
  const h = (i: number) => {
    const dx = Math.abs((i % W) - g[0]);
    const dy = Math.abs(Math.floor(i / W) - g[1]);
    return dx + dy + (SQRT2 - 2) * Math.min(dx, dy);
  };

  // Binary heap of [f, index].
  const heap: [number, number][] = [];
  const push = (f: number, i: number) => {
    heap.push([f, i]);
    let c = heap.length - 1;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (heap[p]![0] <= heap[c]![0]) break;
      [heap[p], heap[c]] = [heap[c]!, heap[p]!];
      c = p;
    }
  };
  const pop = (): number => {
    const top = heap[0]!;
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let p = 0;
      for (;;) {
        const l = 2 * p + 1;
        const r = l + 1;
        let m = p;
        if (l < heap.length && heap[l]![0] < heap[m]![0]) m = l;
        if (r < heap.length && heap[r]![0] < heap[m]![0]) m = r;
        if (m === p) break;
        [heap[p], heap[m]] = [heap[m]!, heap[p]!];
        p = m;
      }
    }
    return top[1];
  };

  gScore[startI] = 0;
  push(h(startI), startI);
  let closest = startI;
  while (heap.length > 0) {
    const cur = pop();
    if (cur === goalI) break;
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (h(cur) < h(closest)) closest = cur;
    const cx = cur % W;
    const cy = Math.floor(cur / W);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        const ny = cy + dy;
        if (!map.isWalkable(nx, ny)) continue;
        if (dx !== 0 && dy !== 0 && (!map.isWalkable(cx + dx, cy) || !map.isWalkable(cx, cy + dy))) continue;
        const ni = idx(nx, ny);
        const cost = gScore[cur]! + (dx !== 0 && dy !== 0 ? SQRT2 : 1);
        if (cost < gScore[ni]!) {
          gScore[ni] = cost;
          came[ni] = cur;
          push(cost + h(ni), ni);
        }
      }
    }
  }
  let reached = goalWalkable;
  if (startI !== goalI && came[goalI] === -1) {
    // Unreachable: settle for the closest tile we could reach.
    goalI = closest;
    reached = false;
  }

  const path: Vec2[] & { reached?: boolean } = [];
  for (let i = goalI; i !== startI && i !== -1; i = came[i]!) {
    path.push({ x: (i % W) + 0.5, y: Math.floor(i / W) + 0.5 });
  }
  path.reverse();
  path.reached = reached;
  if (reached) {
    if (path.length > 0) path[path.length - 1] = { x: goal.x, y: goal.y };
    else path.push({ x: goal.x, y: goal.y });
  } else if (path.length === 0) {
    path.push({ x: (goalI % W) + 0.5, y: Math.floor(goalI / W) + 0.5 });
  }
  return path;
}

/** True if a bot can travel in a straight line from `a` to `b` without touching walls or cover. */
export function canWalkStraight(map: GameMap, a: Vec2, b: Vec2, radius = BOT_RADIUS + 0.05): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return true;
  const px = (-dy / len) * radius;
  const py = (dx / len) * radius;
  for (const k of [-1, 0, 1]) {
    const blocked = traceTiles(a.x + px * k, a.y + py * k, b.x + px * k, b.y + py * k, (tx, ty) => map.tile(tx, ty) !== Tile.Floor);
    if (blocked) return false;
  }
  return true;
}

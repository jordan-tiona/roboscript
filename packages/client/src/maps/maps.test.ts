import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GameMap, isSeen, MAX_BOTS, parseMap } from "@roboscript/engine";

const load = (name: string) => new GameMap(parseMap(name, readFileSync(new URL(`./${name}.txt`, import.meta.url), "utf8")));

describe.each(["crossroads", "bunkers"])("map %s", (name) => {
  const map = load(name);

  it("has a spawn for every bot in a full lobby", () => {
    expect(map.spawns.length).toBeGreaterThanOrEqual(MAX_BOTS);
  });

  it("has no unreachable floor (every floor tile connects to the first spawn)", () => {
    const start = map.spawns[0]!;
    const seen = new Set<number>();
    const queue: [number, number][] = [[Math.floor(start.x), Math.floor(start.y)]];
    while (queue.length > 0) {
      const [x, y] = queue.pop()!;
      const k = y * map.width + x;
      if (seen.has(k) || !map.isWalkable(x, y)) continue;
      seen.add(k);
      queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    let floor = 0;
    for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) if (map.isWalkable(x, y)) floor++;
    expect(seen.size).toBe(floor);
  });

  it("has no spawn in view of another, so nobody is shot on tick 0", () => {
    const pairs: string[] = [];
    map.spawns.forEach((a, i) => map.spawns.forEach((b, j) => {
      if (i < j && isSeen(map, a, b)) pairs.push(`(${a.x},${a.y})-(${b.x},${b.y})`);
    }));
    expect(pairs).toEqual([]);
  });
});

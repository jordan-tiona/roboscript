import { describe, expect, it } from "vitest";
import { floodFill, GameMap, mapProblems, MAX_BOTS } from "@roboscript/engine";
import { MAPS } from "./index";

describe.each(MAPS.map((m) => [m.name, m] as const))("map %s", (_name, data) => {
  const map = new GameMap(data);

  it("has a spawn for every bot in a full lobby", () => {
    expect(map.spawns.length).toBeGreaterThanOrEqual(MAX_BOTS);
  });

  it("has no unreachable floor, unreachable spawn, or spawn in view of another", () => {
    expect(mapProblems(data)).toEqual([]);
    const reach = floodFill(map, map.spawns[0]!);
    let floor = 0;
    let reached = 0;
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        if (!map.isWalkable(x, y)) continue;
        floor++;
        if (reach[y * map.width + x]) reached++;
      }
    }
    expect(reached).toBe(floor);
  });

  it("is symmetric, so every spawn sees equivalent terrain", () => {
    const N = map.width;
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const t = map.tile(x, y);
        if (t !== map.tile(N - 1 - x, y) || t !== map.tile(x, N - 1 - y) || t !== map.tile(y, x)) {
          throw new Error(`asymmetric at (${x}, ${y})`);
        }
      }
    }
  });
});

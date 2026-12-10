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

  it("spreads its spawns around the map", () => {
    for (const a of map.spawns) {
      const nearest = Math.min(...map.spawns.filter((b) => b !== a).map((b) => Math.hypot(a.x - b.x, a.y - b.y)));
      expect(nearest).toBeGreaterThan(50);
    }
  });
});

import { describe, expect, it } from "vitest";
import { GameMap, hasLineOfSight, parseMap } from "@roboscript/engine";
import { MAPS } from "../maps";
import { fieldOfView } from "./renderer";

const grid = (rows: string[]) => new GameMap(parseMap("t", rows.join("\n")));

describe("fieldOfView", () => {
  it("sees everything in an open room and nothing behind a wall", () => {
    const map = grid([
      "###########",
      "#.........#",
      "#.........#",
      "#....#....#",
      "#....#....#",
      "#S...#...S#",
      "###########",
    ]);
    const v = fieldOfView(map, 1, 5, 50);
    const at = (x: number, y: number) => v[y * map.width + x];
    expect(at(4, 5)).toBe(1);
    expect(at(5, 5)).toBe(1); // the wall itself
    expect(at(8, 5)).toBe(0); // straight behind it
    expect(at(6, 1)).toBe(1); // over the top of it
    expect(at(9, 1)).toBe(0); // still shadowed by the top of the wall
  });

  it("is symmetric, and agrees with the engine's center-to-center line of sight on a real map", () => {
    const map = new GameMap(MAPS[0]!);
    const o = map.spawns[0]!;
    const ox = Math.floor(o.x), oy = Math.floor(o.y);
    const v = fieldOfView(map, ox, oy, 40);
    let disagree = 0;
    let total = 0;
    for (let y = oy - 40; y <= oy + 40; y++) {
      for (let x = ox - 40; x <= ox + 40; x++) {
        if (!map.isWalkable(x, y) || (x - ox) ** 2 + (y - oy) ** 2 > 40 * 40) continue;
        total++;
        const seen = v[y * map.width + x] === 1;
        const back = fieldOfView(map, x, y, 40)[oy * map.width + ox] === 1;
        expect(back).toBe(seen);
        if (seen !== hasLineOfSight(map, { x: ox + 0.5, y: oy + 0.5 }, { x: x + 0.5, y: y + 0.5 })) disagree++;
      }
    }
    // Shadowcasting and ray tracing differ only at grazing angles past corners.
    expect(disagree / total).toBeLessThan(0.05);
  }, 60_000);
});

import { generateMap, type MapData } from "@roboscript/engine";

/**
 * Generated maps (design §4.2): 384×384, 12 spawns on a ring, mirrored eight ways for
 * fairness. Generation is deterministic, so a name and seed always give the same map.
 */
export const MAPS: readonly MapData[] = [
  // A bit of everything: scattered buildings, walls, blocks and cover.
  generateMap({ name: "Outskirts", seed: 7 }),
  // Dense buildings: short sightlines and room-to-room fights.
  generateMap({ name: "Old Town", seed: 11, buildings: 30, buildingSize: [10, 24], walls: 50, cover: 160 }),
  // Open ground and rock formations: long sightlines, so positioning and cover decide fights.
  generateMap({
    name: "Badlands", seed: 3, buildings: 3, walls: 6, blocks: 0, rocks: 26, rockSize: [3, 6], cover: 160,
    spawnWalls: true,
  }),
  // A city grid: long straight streets to cross, buildings to fight through.
  generateMap({
    name: "Downtown", seed: 5, streets: { block: 24, street: 7 }, buildings: 0, walls: 0, blocks: 0, cover: 140,
    spawnWalls: true,
  }),
  // Long walls with gaps, making lanes and corridors, with lots of cover between them.
  generateMap({
    name: "Trenches", seed: 9, buildings: 4, walls: 34, wallLength: [24, 56], blocks: 16, blockSize: [2, 3],
    cover: 340, spawnWalls: true,
  }),
];

export const findMap = (name: string): MapData => MAPS.find((m) => m.name === name) ?? MAPS[0]!;

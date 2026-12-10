import { generateMap, type MapData } from "@roboscript/engine";

/**
 * Generated maps (design §4.2): 384×384, 12 spawns on a ring, no symmetry. Generation is
 * deterministic, so a name and seed always give the same map. Counts are for the whole map.
 */
export const MAPS: readonly MapData[] = [
  // A bit of everything: patches of buildings, walls and blocks, with open fields between.
  generateMap({ name: "Outskirts", seed: 7 }),
  // Dense buildings: short sightlines and room-to-room fights.
  generateMap({
    name: "Old Town", seed: 11, buildings: 240, buildingSize: [10, 24], walls: 400, cover: 1280, openGround: 0.12,
  }),
  // Open ground and rock formations: long sightlines, so positioning and cover decide fights.
  generateMap({
    name: "Badlands", seed: 3, buildings: 24, walls: 48, blocks: 0, rocks: 208, rockSize: [3, 6], cover: 1280,
    spawnWalls: true,
  }),
  // A city grid: long straight streets to cross, buildings to fight through, and parks.
  generateMap({
    name: "Downtown", seed: 5, streets: { block: 24, street: 7 }, buildings: 0, walls: 0, blocks: 0, cover: 1120,
    spawnWalls: true,
  }),
  // Long walls with gaps, making lanes and corridors, with lots of cover between them.
  generateMap({
    name: "Trenches", seed: 9, buildings: 32, walls: 272, wallLength: [24, 56], blocks: 128, blockSize: [2, 3],
    cover: 2720, spawnWalls: true,
  }),
];

export const findMap = (name: string): MapData => MAPS.find((m) => m.name === name) ?? MAPS[0]!;

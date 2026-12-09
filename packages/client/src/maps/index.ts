import { generateMap, type MapData } from "@roboscript/engine";

/**
 * Generated maps (design §4.2): 384×384, 12 spawns on a ring, mirrored eight ways for
 * fairness. Generation is deterministic, so a name and seed always give the same map.
 */
export const MAPS: readonly MapData[] = [
  generateMap({ name: "Outskirts", seed: 7 }),
  generateMap({ name: "Old Town", seed: 11, buildings: 30, buildingSize: [10, 24], walls: 50, cover: 160 }),
];

export const findMap = (name: string): MapData => MAPS.find((m) => m.name === name) ?? MAPS[0]!;

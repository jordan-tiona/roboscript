import { parseMap, type MapData } from "@roboscript/engine";
import bunkers from "./bunkers.txt?raw";
import crossroads from "./crossroads.txt?raw";

/** Hand-made maps (design §4.2). Each is 48×48 with 12 spawns, mirrored four ways for fairness. */
export const MAPS: readonly MapData[] = [parseMap("Crossroads", crossroads), parseMap("Bunkers", bunkers)];

export const findMap = (name: string): MapData => MAPS.find((m) => m.name === name) ?? MAPS[0]!;

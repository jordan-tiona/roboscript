import rusher from "../examples/rusher.ts?raw";
import sentinel from "../examples/sentinel.ts?raw";
import starter from "../examples/starter.ts?raw";

export interface Example {
  readonly path: string;
  readonly name: string;
  readonly content: string;
}

/** Read-only example bots, shown under examples/ in the explorer. */
export const EXAMPLES: readonly Example[] = [
  { path: "examples/rusher.ts", name: "Rusher", content: rusher },
  { path: "examples/sentinel.ts", name: "Sentinel", content: sentinel },
];

/** Created in a new workspace. */
export const STARTER_BOT = { path: "bots/my-bot.ts", content: starter };

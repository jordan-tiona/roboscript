import { describe, expect, it } from "vitest";
import { parseMap, RIFLE, Simulation } from "@roboscript/engine";
import { InProcessConnection, MatchRunner, type MatchLogLine } from "./index.js";

/** Wrap a class body into the bundle format the build step produces. */
const bot = (body: string) => `var __bot = (() => {
  const { Robot, distance } = __roboscript;
  ${body}
  return { default: Bot };
})();`;

const IDLE = bot(`class Bot extends Robot {}`);

const ROOM = `
##############
#S...........#
#............#
#.....##.....#
#.....##.....#
#............#
#...........S#
##############`;

async function setup(codes: string[], mapText = ROOM, seed = 1) {
  const sim = new Simulation({ map: parseMap("room", mapText), botCount: codes.length, seed });
  const logs: MatchLogLine[] = [];
  const runner = new MatchRunner(sim, codes.map(() => new InProcessConnection()), { onLog: (l) => logs.push(l) });
  await runner.start(codes);
  return { sim, runner, logs };
}

describe("runtime", () => {
  it("dispatches events before onTick, in registry order, and onTick is optional", async () => {
    const code = bot(`class Bot extends Robot {
      onEnemySpotted(e) { this.log("spotted", e.id, "tick", this.tick); }
      onTick() { this.log("tick", this.tick); }
    }`);
    const { runner, logs } = await setup([code, IDLE], "#########\n#S.....S#\n#########");
    await runner.step();
    expect(logs.filter((l) => l.botId === 0).map((l) => l.text)).toEqual(["spotted 1 tick 0", "tick 0"]);
  });

  it("lets event handlers issue standing orders", async () => {
    const code = bot(`class Bot extends Robot {
      onEnemySpotted(e) { this.fire(e); }
    }`);
    const { runner, sim } = await setup([code, IDLE], "#########\n#S.....S#\n#########");
    let shots = 0;
    for (let i = 0; i < RIFLE.cooldown * 5; i++) shots += (await runner.step()).frame.shots.length;
    expect(shots).toBeGreaterThan(3); // standing fire order kept shooting
    expect(sim.observe(1).self.health + sim.observe(1).self.shield).toBeLessThan(130);
  });

  it("goTo paths around walls to the goal", async () => {
    // Both spawns are on the left; the goal is behind the wall on the right.
    const WALLED = ["##########", "#S...#...#", "#....#...#", "#....#...#", "#S.......#", "##########"].join("\n");
    const code = bot(`class Bot extends Robot {
      onStart() { this.goTo({ x: 7.5, y: 1.5 }); }
      onTick() { if (!this.navigating) this.log("arrived", this.tick); }
    }`);
    const { runner, sim, logs } = await setup([code, IDLE], WALLED);
    for (let i = 0; i < 200 && !logs.some((l) => l.botId === 0 && l.text.startsWith("arrived")); i++) await runner.step();
    const end = sim.observe(0).self.position;
    expect(Math.hypot(end.x - 7.5, end.y - 1.5)).toBeLessThan(0.3);
    expect(logs.some((l) => l.level === "warn")).toBe(false);
  });

  it("goTo heads for the closest reachable point when the goal is sealed off, warning once", async () => {
    const SEALED = ["##########", "#S.......#", "#....###.#", "#....#.#.#", "#S...###.#", "##########"].join("\n");
    const code = bot(`class Bot extends Robot {
      onTick() { this.goTo({ x: 6.5, y: 3.5 }); }
    }`);
    const { runner, sim, logs } = await setup([code, IDLE], SEALED);
    for (let i = 0; i < 150; i++) await runner.step();
    const end = sim.observe(0).self.position;
    expect(Math.hypot(end.x - 6.5, end.y - 3.5)).toBeLessThan(2.1); // nearest reachable tile centers are 2 away
    expect(logs.filter((l) => l.botId === 0 && l.level === "warn")).toHaveLength(1);
  });

  it("logs handler exceptions and keeps running the other handlers", async () => {
    const code = bot(`class Bot extends Robot {
      onEnemySpotted() { throw new Error("boom"); }
      onTick() { this.log("still here"); }
    }`);
    const { runner, logs } = await setup([code, IDLE], "#########\n#S.....S#\n#########");
    await runner.step();
    const mine = logs.filter((l) => l.botId === 0);
    expect(mine[0]).toMatchObject({ level: "error" });
    expect(mine[0]!.text).toMatch(/onEnemySpotted: Error: boom/);
    expect(mine[1]!.text).toBe("still here");
  });

  it("disqualifies a bot without a Robot default export", async () => {
    const { sim, logs } = await setup([`var __bot = { default: 42 };`, IDLE]);
    expect(sim.isAlive(0)).toBe(false);
    expect(logs[0]!.text).toMatch(/default export must be a class that extends Robot/);
  });

  it("discards a tick that overruns the CPU bucket, keeping standing orders", async () => {
    const code = bot(`class Bot extends Robot {
      onTick() {
        if (this.tick === 0) { this.setForward(Infinity); return; }
        if (this.tick === 3) {
          this.stop();
          const until = Date.now() + 530;
          while (Date.now() < until) {}
        }
      }
    }`);
    const { runner, sim, logs } = await setup([code, IDLE]);
    for (let i = 0; i < 6; i++) await runner.step();
    expect(logs.some((l) => l.level === "system" && /CPU overrun/.test(l.text))).toBe(true);
    expect(sim.observe(0).request.ahead).toBe(Infinity); // stop() on tick 3 was discarded
    expect(runner.bucket(0)).toBeLessThan(40);
  });

  it("plays a full match to the end and calls onEnd", async () => {
    const fighter = bot(`class Bot extends Robot {
      onTick() {
        const t = this.nearestEnemy();
        if (t) { this.faceToward(t); this.fire(t); }
        else this.goTo(this.map.center);
      }
      onEnd(r) { this.log("place", r.place); }
    }`);
    const { runner, sim, logs } = await setup([fighter, fighter, fighter], ROOM.replace("#.....##.....#\n#............#", "#.....##.....#\n#.....S......#"));
    while (!sim.over) await runner.step();
    const result = await runner.finish();
    expect(result.placements.filter((p) => p.place === 1).length).toBeGreaterThanOrEqual(1);
    expect(logs.filter((l) => l.text.startsWith("place")).length).toBeGreaterThanOrEqual(1);
  });
});

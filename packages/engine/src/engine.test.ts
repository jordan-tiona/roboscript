import { describe, expect, it } from "vitest";
import {
  ARMOR_FRONT, ARMOR_REAR, ARMOR_SIDE, DT, MAX_SHIELD, RIFLE, SPEED_FORWARD, SPEED_REVERSE, SPEED_STRAFE,
  angleDiff, armorMultiplier, applyMovement, applyTurn, accuracyAt, emptyRequest, GameMap, hitChance, inArc,
  maxSpeedFor, normalizeAngle, parseMap, resolveTileCollisions, Simulation, traceTiles, visibleFraction,
  type Body, type BotId, type GameEvent, type Request,
  MAX_TURN_RATE, VISION_RANGE, MAX_HEALTH, TICKS_PER_SECOND, ZonePlan, insideCircle, type ZoneStage,
} from "./index.js";

const open = (w: number, h: number, extra: (rows: string[][]) => void = () => {}): GameMap => {
  const rows = Array.from({ length: h }, () => Array.from({ length: w }, () => "."));
  extra(rows);
  return new GameMap(parseMap("test", rows.map((r) => r.join("")).join("\n")));
};

const body = (x: number, y: number, heading = 0, req: Partial<Request> = {}): Body => ({
  pos: { x, y }, vel: { x: 0, y: 0 }, heading, request: { ...emptyRequest(), ...req },
});

describe("math", () => {
  it("normalizes angles to (-π, π]", () => {
    expect(normalizeAngle(3 * Math.PI)).toBeCloseTo(Math.PI);
    expect(normalizeAngle(-Math.PI)).toBeCloseTo(Math.PI);
    expect(angleDiff(0.1, -0.1)).toBeCloseTo(-0.2);
    expect(angleDiff(Math.PI - 0.1, -Math.PI + 0.1)).toBeCloseTo(0.2);
  });
});

describe("map", () => {
  it("parses tiles and spawns", () => {
    const map = new GameMap(parseMap("m", "S.#\n.+S"));
    expect(map.width).toBe(3);
    expect(map.spawns).toEqual([{ x: 0.5, y: 0.5 }, { x: 2.5, y: 1.5 }]);
    expect(map.isWalkable(2, 0)).toBe(false);
    expect(map.isWalkable(-1, 0)).toBe(false);
  });

  it("traces every tile a segment crosses", () => {
    const visited: string[] = [];
    traceTiles(0.5, 0.5, 2.5, 1.5, (x, y) => (visited.push(`${x},${y}`), false));
    expect(visited[0]).toBe("0,0");
    expect(visited.at(-1)).toBe("2,1");
    expect(visited).toHaveLength(4);
  });
});

describe("visibility", () => {
  it("sees a bot fully across open ground", () => {
    const map = open(20, 5);
    expect(visibleFraction(map, { x: 1.5, y: 2.5 }, { x: 15.5, y: 2.5 })).toEqual({ sight: 1, combat: 1 });
  });

  it("is blocked by walls", () => {
    const map = open(20, 5, (r) => { for (let y = 0; y < 5; y++) r[y]![8] = "#"; });
    expect(visibleFraction(map, { x: 1.5, y: 2.5 }, { x: 15.5, y: 2.5 }).sight).toBe(0);
  });

  it("is asymmetric around a corner: standing back along the wall sees the corner-hugger first", () => {
    // Wall occupies x >= 10, y < 10, so its corner is at (10, 10).
    const map = open(30, 30, (r) => { for (let y = 0; y < 10; y++) for (let x = 10; x < 30; x++) r[y]![x] = "#"; });
    const hugger = { x: 9.55, y: 9.9 }; // body pokes past the corner, eye doesn't
    const back = { x: 25, y: 11 };      // far along the wall's bottom face
    expect(visibleFraction(map, back, hugger).sight).toBeGreaterThan(0.4);
    expect(visibleFraction(map, hugger, back).sight).toBe(0);
  });

  it("cover protects the bot hugging it, not the one shooting from it", () => {
    const map = open(20, 5, (r) => { r[2]![5] = "+"; });
    const hugger = { x: 4.5, y: 2.5 };  // right next to the cover tile at x = 5
    const open1 = { x: 15.5, y: 2.5 };
    const atHugger = visibleFraction(map, open1, hugger);
    const fromHugger = visibleFraction(map, hugger, open1);
    expect(atHugger.sight).toBe(1);
    expect(atHugger.combat).toBeLessThan(1);
    expect(fromHugger.combat).toBe(1);
  });

  it("cover in the middle of a field protects no one", () => {
    const map = open(30, 5, (r) => { r[2]![15] = "+"; });
    const v = visibleFraction(map, { x: 2.5, y: 2.5 }, { x: 27.5, y: 2.5 });
    expect(v.combat).toBe(1);
  });
});

describe("combat formulas", () => {
  it("hit chance from exposure matches the design table (at close range)", () => {
    expect(hitChance(1, 3)).toBeCloseTo(1);
    expect(hitChance(0.5, 3)).toBeCloseTo(2 / 3);
    expect(hitChance(0.25, 3)).toBeCloseTo(0.4);
  });

  it("accuracy falls off with distance but never reaches zero", () => {
    const { accurateRange: a, halfAccuracyRange: h } = RIFLE;
    expect(accuracyAt(a)).toBe(1);
    expect(accuracyAt(h)).toBeCloseTo(0.5);
    expect(accuracyAt(h + (h - a))).toBeCloseTo(1 / 9); // twice as far past accurate range
    expect(accuracyAt(VISION_RANGE)).toBeGreaterThan(0);
    expect(hitChance(0.5, h)).toBeCloseTo(1 / 3);
  });

  it("front, side and rear armor", () => {
    const t = { x: 0, y: 0 };
    expect(armorMultiplier(0, t, { x: 5, y: 0 })).toBe(ARMOR_FRONT);
    expect(armorMultiplier(0, t, { x: 0, y: 5 })).toBe(ARMOR_SIDE);
    expect(armorMultiplier(0, t, { x: -5, y: 0 })).toBe(ARMOR_REAR);
  });

  it("firing arc is ±45°", () => {
    expect(inArc(0, { x: 0, y: 0 }, { x: 5, y: 4.9 })).toBe(true);
    expect(inArc(0, { x: 0, y: 0 }, { x: 5, y: 5.2 })).toBe(false);
  });
});

describe("movement", () => {
  it("has direction-dependent max speed", () => {
    expect(maxSpeedFor(0)).toBeCloseTo(SPEED_FORWARD);
    expect(maxSpeedFor(Math.PI / 2)).toBeCloseTo(SPEED_STRAFE);
    expect(maxSpeedFor(Math.PI)).toBeCloseTo(SPEED_REVERSE);
  });

  it("drives forward and stops exactly on the remaining distance", () => {
    const b = body(2, 2, 0, { ahead: 5 });
    for (let i = 0; i < 60; i++) applyMovement(b);
    expect(b.pos.x).toBeCloseTo(7, 6);
    expect(b.pos.y).toBeCloseTo(2, 6);
    expect(b.request.ahead).toBe(0);
    expect(Math.hypot(b.vel.x, b.vel.y)).toBe(0);
  });

  it("reaches but never exceeds the forward speed", () => {
    const b = body(2, 2, 0, { ahead: Infinity });
    let maxV = 0;
    for (let i = 0; i < 30; i++) {
      applyMovement(b);
      maxV = Math.max(maxV, Math.hypot(b.vel.x, b.vel.y));
    }
    expect(maxV).toBeCloseTo(SPEED_FORWARD);
    expect(b.request.ahead).toBe(Infinity);
  });

  it("strafes right relative to the heading", () => {
    const b = body(5, 5, 0, { strafe: 2 }); // facing +x, right is +y
    for (let i = 0; i < 60; i++) applyMovement(b);
    expect(b.pos.x).toBeCloseTo(5);
    expect(b.pos.y).toBeCloseTo(7);
  });

  it("respects the speed cap", () => {
    const b = body(2, 2, 0, { ahead: Infinity, speed: 1 });
    for (let i = 0; i < 30; i++) applyMovement(b);
    expect(Math.hypot(b.vel.x, b.vel.y)).toBeCloseTo(1);
  });

  it("turns at most MAX_TURN_RATE per second and counts the turn down", () => {
    const b = body(2, 2, 0, { turn: 1 });
    applyTurn(b);
    expect(b.heading).toBeCloseTo(MAX_TURN_RATE * DT);
    expect(b.request.turn).toBeCloseTo(1 - MAX_TURN_RATE * DT);
    for (let i = 0; i < 30; i++) applyTurn(b);
    expect(b.heading).toBeCloseTo(1);
    expect(b.request.turn).toBe(0);
  });

  it("is pushed out of walls", () => {
    const map = open(10, 10, (r) => { r[5]![5] = "#"; });
    const pos = { x: 4.8, y: 5.5 };
    const hit = resolveTileCollisions(map, pos);
    expect(hit).not.toBeNull();
    expect(pos.x).toBeCloseTo(4.6);
  });
});

// ── Simulation ──────────────────────────────────────────────────────────────

const ARENA = `
####################
#S................S#
#..................#
#..................#
#S................S#
####################`;

function run(sim: Simulation, decide: (id: BotId, sim: Simulation) => Partial<Request> | null, ticks: number) {
  const events = new Map<BotId, GameEvent[]>();
  for (let i = 0; i < ticks && !sim.over; i++) {
    const reqs = new Map<BotId, Request | null>();
    for (let id = 0; id < sim.botCount; id++) {
      if (!sim.isAlive(id)) continue;
      const obs = sim.observe(id);
      events.set(id, [...(events.get(id) ?? []), ...obs.events]);
      const d = decide(id, sim);
      reqs.set(id, d ? { ...obs.request, ...d } : null);
    }
    sim.step(reqs);
  }
  return events;
}

const DUEL = parseMap("duel", ["#########", "#S.....S#", "#########"].join("\n"));

describe("simulation", () => {
  const map = parseMap("arena", ARENA);

  it("delivers enemySpotted on tick 0", () => {
    const sim = new Simulation({ map, botCount: 2, seed: 1 });
    expect(sim.observe(0).events.map((e) => e.type)).toEqual(["zoneAnnounced", "enemySpotted"]);
  });

  it("is reproducible from the seed", () => {
    const play = () => {
      const sim = new Simulation({ map, botCount: 4, seed: 42 });
      run(sim, (id) => {
        const target = sim.observe(id).enemies[0];
        return target ? { fire: target.id, turn: angleDiff(sim.observe(id).self.heading,
          Math.atan2(target.position.y - sim.observe(id).self.position.y, target.position.x - sim.observe(id).self.position.x)) } : {};
      }, 2000);
      return sim.result();
    };
    expect(play()).toEqual(play());
  });

  it("fights to a finish: shields break, a bot is destroyed, placements are assigned", () => {
    const sim = new Simulation({ map, botCount: 2, seed: 7 });
    const events = run(sim, (id) => {
      if (id === 1) return {}; // bot 1 never shoots, so bot 0 must win
      const obs = sim.observe(id);
      const t = obs.enemies[0];
      if (!t) return {};
      const turn = angleDiff(obs.self.heading, Math.atan2(t.position.y - obs.self.position.y, t.position.x - obs.self.position.x));
      return { fire: t.id, turn, ahead: Math.max(0, t.distance - 6) };
    }, 3000);
    expect(sim.over).toBe(true);
    const all = [...events.values()].flat().map((e) => e.type);
    expect(all).toContain("shotHit");
    expect(all).toContain("shieldBroken");
    expect(all).toContain("enemyShieldBroken");
    const result = sim.result();
    expect(result.placements.map((p) => p.place).sort()).toEqual([1, 2]);
    expect(result.placements.find((p) => p.place === 1)).toMatchObject({ id: 0, kills: 1 });
  });

  it("bots that die on the same tick share a placement", () => {
    // Mirror-image bots with perfect visibility trade identical hits.
    const sim = new Simulation({ map: DUEL, botCount: 2, seed: 1 });
    run(sim, (id) => ({ fire: 1 - id }), 500);
    expect(sim.result().placements.map((p) => p.place)).toEqual([1, 1]);
  });

  it("keeps standing orders when a request is missing", () => {
    const sim = new Simulation({ map, botCount: 2, seed: 3 });
    const start = sim.observe(0).self.position;
    sim.step(new Map([[0, { ...sim.observe(0).request, ahead: 3 }]]));
    for (let i = 0; i < 40; i++) sim.step(new Map());
    const end = sim.observe(0).self.position;
    expect(Math.hypot(end.x - start.x, end.y - start.y)).toBeCloseTo(3, 1);
  });

  it("does not fire outside the arc, and notes why once", () => {
    const sim = new Simulation({ map: DUEL, botCount: 2, seed: 3 });
    const target = sim.observe(0).enemies[0]!;
    // Turn to face directly away (15 ticks at 12°), then order fire.
    sim.step(new Map([[0, { ...sim.observe(0).request, turn: Math.PI }]]));
    for (let i = 0; i < 15; i++) sim.step(new Map());
    const out1 = sim.step(new Map([[0, { ...sim.observe(0).request, fire: target.id }]]));
    const out2 = sim.step(new Map());
    expect(out1.frame.shots).toHaveLength(0);
    expect(out1.notes.get(0)?.[0]).toMatch(/off heading/);
    expect(out2.notes.get(0)).toBeUndefined();
  });

  it("regenerates shields after the delay", () => {
    const sim = new Simulation({ map: DUEL, botCount: 2, seed: 1 });
    // One hit from bot 0, then nobody fires.
    sim.step(new Map([[0, { ...sim.observe(0).request, fire: 1 }]]));
    sim.step(new Map([[0, { ...sim.observe(0).request, fire: null }]]));
    const hurt = sim.observe(1).self.shield;
    expect(hurt).toBeLessThan(MAX_SHIELD);
    const events: string[] = [];
    for (let i = 0; i < 100; i++) {
      sim.step(new Map());
      events.push(...sim.observe(1).events.map((e) => e.type));
    }
    expect(sim.observe(1).self.shield).toBe(MAX_SHIELD);
    expect(events).toContain("shieldRestored");
  });
});

describe("zone", () => {
  const big = open(60, 60, (r) => { r[30]![30] = "#"; r[5]![5] = "S"; r[54]![54] = "S"; });
  const stages: ZoneStage[] = [
    { wait: 1, shrink: 2, radius: 0.5, damagePerSecond: 3 },
    { wait: 1, shrink: 1, radius: 0, damagePerSecond: 30 },
  ];
  const T = TICKS_PER_SECOND;

  it("waits, shrinks onto the announced circle, then closes", () => {
    const plan = new ZonePlan(big, 5, stages);
    const first = plan.at(0);
    expect(first).toMatchObject({ stage: 1, phase: "waiting", ticksLeft: T });
    expect(first.radius).toBeGreaterThan(Math.hypot(30, 30)); // covers the whole map
    expect(first.next.radius).toBe(15);
    expect(plan.at(2 * T)).toMatchObject({ stage: 1, phase: "shrinking", ticksLeft: T });
    expect(plan.at(2 * T).radius).toBeCloseTo((first.radius + 15) / 2);
    expect(plan.at(3 * T)).toMatchObject({ stage: 2, phase: "waiting", radius: 15 });
    const closed = plan.at(5 * T);
    expect(closed).toMatchObject({ stage: 2, phase: "closed", radius: 0, ticksLeft: Infinity, damagePerSecond: 30 });
    expect(plan.announcements).toEqual([0, 3 * T]);
  });

  it("nests every circle inside the last, centered on floor, sometimes hanging off the map", () => {
    let overhangs = 0;
    for (let seed = 0; seed < 50; seed++) {
      const plan = new ZonePlan(big, seed, stages);
      const a = plan.at(0).next;
      const b = plan.at(3 * T).next;
      expect(Math.hypot(a.center.x - b.center.x, a.center.y - b.center.y)).toBeLessThanOrEqual(a.radius - b.radius + 1e-9);
      for (const c of [a, b]) expect(big.isWalkable(Math.floor(c.center.x), Math.floor(c.center.y))).toBe(true);
      const { x, y } = a.center;
      if (x - a.radius < 0 || y - a.radius < 0 || x + a.radius > 60 || y + a.radius > 60) overhangs++;
      // The shrinking circle always contains the one it's shrinking onto.
      for (let t = 2 * T; t <= 3 * T; t += 3) {
        const z = plan.at(t);
        expect(Math.hypot(z.center.x - a.center.x, z.center.y - a.center.y) + a.radius).toBeLessThanOrEqual(z.radius + 1e-9);
      }
    }
    expect(overhangs).toBeGreaterThan(10);
  });

  it("damages bots outside the circle, through the shield, and eliminates them with no killer", () => {
    const sim = new Simulation({ map: big.data, botCount: 2, seed: 2, zone: stages });
    const announced: GameEvent[] = [];
    while (!sim.over) {
      announced.push(...sim.observe(0).events.filter((e) => e.type === "zoneAnnounced"));
      const before = sim.observe(0).self;
      const outside = !insideCircle(sim.zone.at(sim.tick + 1), before.position);
      sim.step(new Map());
      if (outside && sim.isAlive(0)) {
        expect(sim.observe(0).self.shield).toBe(MAX_SHIELD);
        expect(sim.observe(0).self.health).toBeLessThan(before.health);
      }
    }
    expect(announced).toHaveLength(2);
    // Neither bot moves, so the zone ends the match, and it credits nobody with a kill.
    expect(sim.result().placements.map((p) => p.kills)).toEqual([0, 0]);
    expect(sim.tick).toBeLessThanOrEqual(5 * T + Math.ceil((MAX_HEALTH / 30) * T) + 1);
  });

  it("can be turned off", () => {
    const sim = new Simulation({ map: big.data, botCount: 2, seed: 2, zone: [] });
    expect(sim.observe(0).events.map((e) => e.type)).not.toContain("zoneAnnounced");
    for (let i = 0; i < 200; i++) sim.step(new Map());
    expect(sim.observe(0).self.health).toBe(MAX_HEALTH);
  });
});

import { armorMultiplier, hitChance, inArc, offArcAngle } from "./combat.js";
import {
  BOT_RADIUS, DEFAULT_TICK_LIMIT, MAX_BOTS, MAX_HEALTH, MAX_SHIELD, RIFLE, SHIELD_REGEN_DELAY,
  SHIELD_REGEN_PER_TICK, TICKS_PER_SECOND, VISION_RANGE, ZONE_STAGES, type ZoneStage,
} from "./constants.js";
import { GameMap, Tile, type MapData } from "./map.js";
import { angleTo, distance } from "./math.js";
import { applyMovement, applyTurn, resolveTileCollisions, type Body } from "./movement.js";
import { hashSeed, Rng } from "./rng.js";
import {
  emptyRequest,
  type BotFrame, type BotId, type EnemySnapshot, type Frame, type GameEvent, type MatchInfo, type MatchResult,
  type Observation, type Placement, type Request, type ShotFrame,
} from "./types.js";
import { visibleFraction } from "./visibility.js";
import { insideCircle, ZonePlan } from "./zone.js";

interface BotState extends Body {
  readonly id: BotId;
  health: number;
  shield: number;
  gunCooldown: number;
  lastDamageTick: number;
  alive: boolean;
  eliminatedTick: number | null;
  kills: number;
  /** Last "fire ignored" reason, so the console isn't spammed every tick. */
  lastNote: string | null;
}

export interface SimulationConfig {
  readonly map: MapData;
  readonly botCount: number;
  readonly seed: number;
  readonly tickLimit?: number;
  /** Zone stages (§4.8). Defaults to ZONE_STAGES; empty for no zone. */
  readonly zone?: readonly ZoneStage[];
}

export interface TickOutput {
  /** Drawable state after the tick. */
  readonly frame: Frame;
  /** Debug notes per bot ("fire ignored: …"), for the test arena console. */
  readonly notes: ReadonlyMap<BotId, readonly string[]>;
  readonly over: boolean;
}

/** One bot's view of another, computed after movement each tick. */
type SeenMap = Map<BotId, EnemySnapshot>;

export class Simulation {
  readonly map: GameMap;
  readonly seed: number;
  readonly tickLimit: number;
  readonly zone: ZonePlan;
  private _tick = 0;
  private readonly bots: BotState[];
  private readonly rng: Rng;
  /** For each observer, the enemies it sees right now. */
  private seen = new Map<BotId, SeenMap>();
  /** Events waiting to be delivered with each bot's next observation. */
  private pending = new Map<BotId, GameEvent[]>();
  private lastShots: ShotFrame[] = [];

  constructor(config: SimulationConfig) {
    const { map, botCount, seed } = config;
    if (botCount < 1 || botCount > MAX_BOTS) throw new Error(`Bot count must be 1–${MAX_BOTS}`);
    if (map.spawns.length < botCount) {
      throw new Error(`Map "${map.name}" has ${map.spawns.length} spawns, needs ${botCount}`);
    }
    this.map = new GameMap(map);
    this.seed = seed;
    this.tickLimit = config.tickLimit ?? DEFAULT_TICK_LIMIT;
    this.rng = new Rng(hashSeed(seed, "match"));
    this.zone = new ZonePlan(this.map, seed, config.zone ?? ZONE_STAGES);

    const spawns = this.rng.shuffle([...map.spawns]);
    const center = this.map.center;
    this.bots = Array.from({ length: botCount }, (_, id): BotState => {
      const spawn = spawns[id]!;
      return {
        id,
        pos: { x: spawn.x, y: spawn.y },
        vel: { x: 0, y: 0 },
        heading: angleTo(spawn, center),
        request: emptyRequest(),
        health: MAX_HEALTH,
        shield: MAX_SHIELD,
        gunCooldown: 0,
        lastDamageTick: -Infinity,
        alive: true,
        eliminatedTick: null,
        kills: 0,
        lastNote: null,
      };
    });
    for (const bot of this.bots) this.pending.set(bot.id, []);
    this.announceZone(0);

    // Initial visibility, so bots that start in view get onEnemySpotted on tick 0.
    const initial = this.computeSeen(0);
    this.emitSpottedLost(initial);
    this.seen = initial;
  }

  get tick(): number {
    return this._tick;
  }

  get botCount(): number {
    return this.bots.length;
  }

  get aliveCount(): number {
    return this.bots.filter((b) => b.alive).length;
  }

  get over(): boolean {
    return this.aliveCount <= 1 || this._tick >= this.tickLimit;
  }

  isAlive(id: BotId): boolean {
    return this.bots[id]?.alive ?? false;
  }

  matchInfo(id: BotId): MatchInfo {
    return { botId: id, botCount: this.bots.length, map: this.map.data, seed: hashSeed(this.seed, "bot", id) };
  }

  /** What a bot is told at the start of the current tick. */
  observe(id: BotId): Observation {
    const bot = this.bot(id);
    return {
      tick: this._tick,
      self: {
        id,
        position: { x: bot.pos.x, y: bot.pos.y },
        velocity: { x: bot.vel.x, y: bot.vel.y },
        heading: bot.heading,
        health: bot.health,
        shield: bot.shield,
        gunCooldown: bot.gunCooldown,
      },
      enemies: [...(this.seen.get(id)?.values() ?? [])],
      aliveCount: this.aliveCount,
      zone: this.zone.at(this._tick),
      events: this.pending.get(id) ?? [],
      request: { ...bot.request },
    };
  }

  /** Current drawable state. */
  frame(): Frame {
    const bots: BotFrame[] = this.bots.map((b) => ({
      id: b.id, x: b.pos.x, y: b.pos.y, heading: b.heading, health: b.health, shield: b.shield, alive: b.alive,
      gunCooldown: b.gunCooldown, speed: Math.hypot(b.vel.x, b.vel.y), request: { ...b.request },
    }));
    const seen: Record<BotId, BotId[]> = {};
    for (const [observer, map] of this.seen) seen[observer] = [...map.keys()];
    return { tick: this._tick, bots, shots: this.lastShots, seen, zone: this.zone.at(this._tick) };
  }

  /**
   * Resolve one tick. `requests` holds each bot's new standing orders; a missing
   * or null entry keeps the previous ones (an overrun tick, §5.6).
   */
  step(requests: ReadonlyMap<BotId, Request | null | undefined>): TickOutput {
    if (this.over) return { frame: this.frame(), notes: new Map(), over: true };
    const next = this._tick + 1;
    const alive = this.bots.filter((b) => b.alive);
    const notes = new Map<BotId, string[]>();
    const note = (id: BotId, kind: string, text: string) => {
      const bot = this.bot(id);
      if (bot.lastNote === kind) return;
      bot.lastNote = kind;
      let list = notes.get(id);
      if (!list) notes.set(id, (list = []));
      list.push(text);
    };

    // Events from last tick have been delivered.
    for (const bot of this.bots) this.pending.set(bot.id, []);

    // 1. New standing orders.
    for (const bot of alive) {
      const req = requests.get(bot.id);
      if (req) bot.request = this.sanitize(req, bot.id);
    }

    // 2. Cooldowns.
    for (const bot of alive) if (bot.gunCooldown > 0) bot.gunCooldown--;

    // 3. Turning, movement, and tile collisions.
    for (const bot of alive) {
      applyTurn(bot);
      applyMovement(bot);
      const hit = resolveTileCollisions(this.map, bot.pos);
      if (hit) {
        this.stopBody(bot);
        this.emit(bot.id, { type: "collision", with: hit.tile === Tile.Cover ? "cover" : "wall", at: hit.at });
      }
    }

    // 4. Bot–bot collisions: push apart symmetrically.
    for (let i = 0; i < alive.length; i++) {
      for (let j = i + 1; j < alive.length; j++) {
        const a = alive[i]!;
        const b = alive[j]!;
        let dx = b.pos.x - a.pos.x;
        let dy = b.pos.y - a.pos.y;
        let d = Math.hypot(dx, dy);
        if (d >= 2 * BOT_RADIUS) continue;
        if (d < 1e-9) {
          dx = 1;
          dy = 0;
          d = 1;
        }
        const push = (2 * BOT_RADIUS - Math.hypot(b.pos.x - a.pos.x, b.pos.y - a.pos.y)) / 2;
        a.pos.x -= (dx / d) * push;
        a.pos.y -= (dy / d) * push;
        b.pos.x += (dx / d) * push;
        b.pos.y += (dy / d) * push;
        resolveTileCollisions(this.map, a.pos);
        resolveTileCollisions(this.map, b.pos);
        this.stopBody(a);
        this.stopBody(b);
        const at = { x: (a.pos.x + b.pos.x) / 2, y: (a.pos.y + b.pos.y) / 2 };
        this.emit(a.id, { type: "collision", with: b.id, at });
        this.emit(b.id, { type: "collision", with: a.id, at });
      }
    }

    // 5. Visibility at the new positions.
    const seenNow = this.computeSeen(next);

    // 6. Fire, in bot id order so the shared random rolls are reproducible.
    const shots: ShotFrame[] = [];
    const hits: { shooter: BotState; target: BotState; damage: number; chance: number }[] = [];
    for (const shooter of alive) {
      const targetId = shooter.request.fire;
      if (targetId === null) continue;
      const target = this.bots[targetId];
      const view = seenNow.get(shooter.id)?.get(targetId);
      if (!target || !target.alive || !view) continue; // cleared below
      if (shooter.gunCooldown > 0) continue;
      const dist = distance(shooter.pos, target.pos);
      if (!inArc(shooter.heading, shooter.pos, target.pos)) {
        const off = (offArcAngle(shooter.heading, shooter.pos, target.pos) * 180) / Math.PI;
        note(shooter.id, "arc", `fire ignored: target ${targetId} is ${off.toFixed(0)}° off heading (arc ±${(RIFLE.arc * 180) / Math.PI}°)`);
        continue;
      }
      shooter.lastNote = null;
      shooter.gunCooldown = RIFLE.cooldown;
      const chance = hitChance(view.visibleFraction, dist);
      const hit = this.rng.next() < chance;
      shots.push({ shooter: shooter.id, target: targetId, from: { ...shooter.pos }, to: { ...target.pos }, hit });
      if (hit) {
        const damage = RIFLE.damage * armorMultiplier(target.heading, target.pos, shooter.pos);
        hits.push({ shooter, target, damage, chance });
      } else {
        this.emit(shooter.id, { type: "shotMissed", target: view, hitChance: chance });
        this.emit(target.id, {
          type: "missedBy", attackerId: shooter.id, from: { ...shooter.pos }, angle: angleTo(target.pos, shooter.pos),
        });
      }
    }

    // 7. Damage, all at once. Zone deaths have no killer.
    const killers = new Map<BotId, BotId | null>();
    for (const { shooter, target, damage, chance } of hits) {
      const shieldBefore = target.shield;
      const shieldDamage = Math.min(target.shield, damage);
      const healthDamage = damage - shieldDamage;
      target.shield -= shieldDamage;
      target.health = Math.max(0, target.health - healthDamage);
      target.lastDamageTick = next;

      this.emit(target.id, {
        type: "hitBy", attackerId: shooter.id, from: { ...shooter.pos }, angle: angleTo(target.pos, shooter.pos),
        damage, shieldDamage, healthDamage,
      });
      this.emit(shooter.id, { type: "shotHit", target: seenNow.get(shooter.id)!.get(target.id)!, damage, hitChance: chance });

      if (shieldBefore > 0 && target.shield === 0) {
        this.emit(target.id, { type: "shieldBroken", overflow: healthDamage });
        for (const [observerId, views] of seenNow) {
          const enemy = views.get(target.id);
          if (!enemy || observerId === target.id) continue;
          const byYou = observerId === shooter.id;
          const attackerVisible = byYou || views.has(shooter.id);
          this.emit(observerId, {
            type: "enemyShieldBroken", enemy, byYou, ...(attackerVisible ? { attackerId: shooter.id } : {}),
          });
        }
      }
      if (target.health <= 0 && !killers.has(target.id)) killers.set(target.id, shooter.id);
    }
    const zone = this.zone.at(next);
    const zoneDamage = zone.damagePerSecond / TICKS_PER_SECOND;
    for (const bot of alive) {
      if (zoneDamage <= 0 || insideCircle(zone, bot.pos)) continue;
      bot.health = Math.max(0, bot.health - zoneDamage);
      if (bot.health <= 0 && !killers.has(bot.id)) killers.set(bot.id, null);
    }

    // Eliminations.
    for (const [victimId, killerId] of killers) {
      const victim = this.bot(victimId);
      victim.alive = false;
      victim.eliminatedTick = next;
      victim.vel = { x: 0, y: 0 };
      if (killerId !== null) this.bot(killerId).kills++;
      for (const [observerId, views] of seenNow) {
        const enemy = views.get(victimId);
        if (enemy) this.emit(observerId, { type: "enemyDestroyed", enemy, byYou: observerId === killerId });
      }
    }
    for (const victimId of killers.keys()) seenNow.delete(victimId);
    for (const views of seenNow.values()) for (const victimId of killers.keys()) views.delete(victimId);

    // 8. Shield regeneration.
    for (const bot of this.bots) {
      if (!bot.alive || bot.shield >= MAX_SHIELD) continue;
      if (next - bot.lastDamageTick < SHIELD_REGEN_DELAY) continue;
      bot.shield = Math.min(MAX_SHIELD, bot.shield + SHIELD_REGEN_PER_TICK);
      if (bot.shield === MAX_SHIELD) this.emit(bot.id, { type: "shieldRestored" });
    }

    // 9. Spotted / lost, then fire orders clear when the target is out of view.
    this.emitSpottedLost(seenNow);
    this.seen = seenNow;
    for (const bot of this.bots) {
      if (!bot.alive || bot.request.fire === null) continue;
      if (!seenNow.get(bot.id)?.has(bot.request.fire)) {
        bot.request.fire = null;
        bot.lastNote = null;
      }
    }

    this.announceZone(next);
    this.lastShots = shots;
    this._tick = next;
    return { frame: this.frame(), notes, over: this.over };
  }

  /**
   * Remove a bot that failed to start, crashed its worker, or hung (§5.6).
   * Counts as an elimination on the current tick, with no killer.
   */
  disqualify(id: BotId): void {
    const bot = this.bot(id);
    if (!bot.alive) return;
    for (const [observerId, views] of this.seen) {
      const enemy = views.get(id);
      if (enemy && observerId !== id) this.emit(observerId, { type: "enemyDestroyed", enemy, byYou: false });
      views.delete(id);
    }
    this.seen.delete(id);
    bot.alive = false;
    bot.eliminatedTick = this._tick;
    bot.vel = { x: 0, y: 0 };
  }

  /** Placements, valid once the match is over (or for the current standings). */
  result(): MatchResult {
    // Survivors first (ranked by health + shield), then by how late they were eliminated.
    const key = (b: BotState): [number, number] => (b.alive ? [1, b.health + b.shield] : [0, b.eliminatedTick ?? 0]);
    const compare = (a: BotState, b: BotState): number => {
      const [ka, va] = key(a);
      const [kb, vb] = key(b);
      return kb - ka || vb - va;
    };
    const sorted = [...this.bots].sort(compare);
    const placements: Placement[] = [];
    sorted.forEach((bot, i) => {
      const prev = sorted[i - 1];
      const tied = prev !== undefined && compare(prev, bot) === 0;
      const place = tied ? placements[i - 1]!.place : i + 1;
      placements.push({ id: bot.id, place, eliminatedTick: bot.eliminatedTick, kills: bot.kills });
    });
    return { ticks: this._tick, placements };
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private bot(id: BotId): BotState {
    const bot = this.bots[id];
    if (!bot) throw new Error(`No bot ${id}`);
    return bot;
  }

  private emit(id: BotId, event: GameEvent): void {
    if (!this.bot(id).alive) return;
    this.pending.get(id)!.push(event);
  }

  /** Tell every living bot about a zone stage that starts on `tick`. */
  private announceZone(tick: number): void {
    if (!this.zone.announcements.includes(tick)) return;
    const zone = this.zone.at(tick);
    for (const bot of this.bots) this.emit(bot.id, { type: "zoneAnnounced", zone });
  }

  private stopBody(bot: BotState): void {
    bot.vel.x = 0;
    bot.vel.y = 0;
    bot.request.ahead = 0;
    bot.request.strafe = 0;
  }

  private computeSeen(tick: number): Map<BotId, SeenMap> {
    const result = new Map<BotId, SeenMap>();
    const alive = this.bots.filter((b) => b.alive);
    for (const observer of alive) {
      const views: SeenMap = new Map();
      for (const target of alive) {
        if (target === observer) continue;
        const dist = distance(observer.pos, target.pos);
        if (dist > VISION_RANGE) continue;
        const vis = visibleFraction(this.map, observer.pos, target.pos);
        if (vis.sight <= 0) continue;
        views.set(target.id, Object.freeze({
          id: target.id,
          tick,
          position: Object.freeze({ x: target.pos.x, y: target.pos.y }),
          velocity: Object.freeze({ x: target.vel.x, y: target.vel.y }),
          heading: target.heading,
          visibleFraction: vis.combat,
          distance: dist,
        }));
      }
      result.set(observer.id, views);
    }
    return result;
  }

  private emitSpottedLost(now: Map<BotId, SeenMap>): void {
    for (const [observerId, views] of now) {
      const before = this.seen.get(observerId);
      for (const [id, enemy] of views) {
        if (!before?.has(id)) this.emit(observerId, { type: "enemySpotted", enemy });
      }
      if (!before) continue;
      for (const [id, enemy] of before) {
        if (!views.has(id) && this.isAlive(id)) this.emit(observerId, { type: "enemyLost", enemy });
      }
    }
  }

  private sanitize(raw: Request, self: BotId): Request {
    const num = (v: unknown, fallback: number): number => (typeof v === "number" && !Number.isNaN(v) ? v : fallback);
    const fire = raw.fire;
    const validFire =
      typeof fire === "number" && Number.isInteger(fire) && fire !== self && fire >= 0 && fire < this.bots.length;
    return {
      ahead: num(raw.ahead, 0),
      strafe: num(raw.strafe, 0),
      turn: num(raw.turn, 0),
      speed: Math.max(0, num(raw.speed, Infinity)),
      fire: validFire ? fire : null,
    };
  }
}


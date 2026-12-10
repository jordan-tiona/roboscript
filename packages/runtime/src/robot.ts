import {
  angleDiff, angleTo, accuracyAt as rifleAccuracyAt, armorMultiplier, DECELERATION, distance, GameMap, hitChance as rifleHitChance,
  inArc as rifleInArc, MAX_HEALTH, MAX_SHIELD, maxSpeedFor, RIFLE, Rng, SPEED_FORWARD, visibleFraction as engineVisibleFraction,
  hasLineOfSight, insideCircle, VISION_RANGE,
  type BotId, type Circle, type ZoneState, type EnemySnapshot, type GameEvent, type GameEventType, type MatchInfo, type Observation, type Request,
  type Vec2,
} from "@roboscript/engine";
import { canWalkStraight, findPath } from "./pathfinding.js";

// ── Event payload types (what handlers receive) ──────────────────────────────

type EventOf<T extends GameEventType> = Extract<GameEvent, { type: T }>;
export type Enemy = EnemySnapshot;
export type HitByEvent = EventOf<"hitBy">;
export type MissedByEvent = EventOf<"missedBy">;
export type ShieldBrokenEvent = EventOf<"shieldBroken">;
export type ShotHitEvent = EventOf<"shotHit">;
export type ShotMissedEvent = EventOf<"shotMissed">;
export type EnemyShieldBrokenEvent = EventOf<"enemyShieldBroken">;
export type EnemyDestroyedEvent = EventOf<"enemyDestroyed">;
export type CollisionEvent = EventOf<"collision">;
/** The shrinking zone (§4.8): the safe circle, where it's heading, and when. */
export type Zone = ZoneState;

export interface MatchEnd {
  readonly place: number;
  readonly kills: number;
  readonly ticksSurvived: number;
}

export interface CpuInfo {
  /** Milliseconds used so far this tick. */
  readonly used: number;
  /** Milliseconds left in the bucket at the start of this tick. */
  readonly bucket: number;
  /** Milliseconds added to the bucket each tick. */
  readonly perTick: number;
}

export type LogLevel = "log" | "warn" | "error";
export interface LogLine {
  readonly level: LogLevel;
  readonly text: string;
}

/**
 * Event handler registry, in dispatch order (§5.3). Adding an event means adding a
 * line here, a type to the engine's GameEvent union, and an empty handler on Robot.
 */
export const EVENT_HANDLERS = [
  ["enemySpotted", "onEnemySpotted", (e: EventOf<"enemySpotted">) => e.enemy],
  ["enemyLost", "onEnemyLost", (e: EventOf<"enemyLost">) => e.enemy],
  ["hitBy", "onHitBy", (e: HitByEvent) => e],
  ["missedBy", "onMissedBy", (e: MissedByEvent) => e],
  ["shieldBroken", "onShieldBroken", (e: ShieldBrokenEvent) => e],
  ["shieldRestored", "onShieldRestored", () => undefined],
  ["shotHit", "onShotHit", (e: ShotHitEvent) => e],
  ["shotMissed", "onShotMissed", (e: ShotMissedEvent) => e],
  ["enemyShieldBroken", "onEnemyShieldBroken", (e: EnemyShieldBrokenEvent) => e],
  ["enemyDestroyed", "onEnemyDestroyed", (e: EnemyDestroyedEvent) => e],
  ["collision", "onCollision", (e: CollisionEvent) => e],
  ["zoneAnnounced", "onZoneAnnounced", (e: EventOf<"zoneAnnounced">) => e.zone],
] as const;

const PRIORITY = new Map<GameEventType, number>(EVENT_HANDLERS.map(([type], i) => [type, i]));

// ── Internal state, hidden from bot code ─────────────────────────────────────

const MAX_LOG_LINES = 20;
const MAX_LOG_BYTES = 4096;
const ARRIVE_DISTANCE = 0.25;
const TURN_IN_PLACE = Math.PI / 3; // 60°

interface Nav {
  goal: Vec2;
  path: Vec2[];
  active: boolean;
  /** Set once we've warned that the goal can't be reached, so the console isn't flooded. */
  warned?: boolean;
}

interface Internals {
  info: MatchInfo;
  map: GameMap;
  rng: Rng;
  obs: Observation;
  req: Request;
  nav: Nav | null;
  logs: LogLine[];
  logBytes: number;
  logTruncated: boolean;
  cpuStart: number;
  bucket: number;
}

const internals = new WeakMap<Robot, Internals>();

function inner(bot: Robot): Internals {
  const i = internals.get(bot);
  if (!i) throw new Error("Robot is not running in a match yet (constructor code can't use the API; use onStart)");
  return i;
}

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** The standing orders, exposed as `this.request`. Writing a field by hand cancels goTo. */
class RequestHandle implements Request {
  constructor(private readonly bot: Robot) {}
  private get r(): Request { return inner(this.bot).req; }
  private manual(): void { const nav = inner(this.bot).nav; if (nav) nav.active = false; }

  get ahead(): number { return this.r.ahead; }
  set ahead(v: number) { this.manual(); this.r.ahead = v; }
  get strafe(): number { return this.r.strafe; }
  set strafe(v: number) { this.manual(); this.r.strafe = v; }
  get turn(): number { return this.r.turn; }
  set turn(v: number) { this.manual(); this.r.turn = v; }
  get speed(): number { return this.r.speed; }
  set speed(v: number) { this.r.speed = v; }
  get fire(): BotId | null { return this.r.fire; }
  set fire(v: BotId | null) { this.r.fire = v; }

  toJSON(): Request { return { ...this.r }; }
}

/**
 * Base class for every bot. Extend it, export your class as the module's default
 * export, and override `onTick` and any event handlers you need.
 */
export abstract class Robot {
  readonly #request = new RequestHandle(this);

  // ── Lifecycle ─────────────────────────────────────────────────────────────
  /** Runs once before tick 0, with its own 1 s budget. */
  onStart(): void {}
  /** Runs every tick, after event handlers. */
  onTick(): void {}
  /** Runs once when the match ends for this bot. */
  onEnd(_result: MatchEnd): void {}

  // ── Events (called before onTick, in this order) ──────────────────────────
  /** An enemy became visible this tick. */
  onEnemySpotted(_enemy: Enemy): void {}
  /** An enemy left view; this is its last snapshot. */
  onEnemyLost(_enemy: Enemy): void {}
  /** You were hit. Exact numbers, since it's your own bot. */
  onHitBy(_e: HitByEvent): void {}
  /** You were shot at and missed. Still reveals where the attacker is. */
  onMissedBy(_e: MissedByEvent): void {}
  /** Your shield reached 0. */
  onShieldBroken(_e: ShieldBrokenEvent): void {}
  /** Your shield finished regenerating. */
  onShieldRestored(): void {}
  /** Your shot hit. `damage` is the total, not split into shield and health. */
  onShotHit(_e: ShotHitEvent): void {}
  /** Your shot missed. */
  onShotMissed(_e: ShotMissedEvent): void {}
  /** A bot you can see lost its shield (the hitmarker cue). */
  onEnemyShieldBroken(_e: EnemyShieldBrokenEvent): void {}
  /** A bot you could see was destroyed. */
  onEnemyDestroyed(_e: EnemyDestroyedEvent): void {}
  /** You bumped into a wall, cover, or another bot. Remaining movement was cleared. */
  onCollision(_e: CollisionEvent): void {}
  /** A zone stage began (also on tick 0): `zone.next` is where the safe circle is heading. */
  onZoneAnnounced(_zone: Zone): void {}

  // ── Own state ─────────────────────────────────────────────────────────────
  get id(): BotId { return inner(this).info.botId; }
  get x(): number { return inner(this).obs.self.position.x; }
  get y(): number { return inner(this).obs.self.position.y; }
  get position(): Vec2 { return inner(this).obs.self.position; }
  get velocity(): Vec2 { return inner(this).obs.self.velocity; }
  get speed(): number { const v = this.velocity; return Math.hypot(v.x, v.y); }
  /** Body heading in radians. 0 = +x (east); positive is clockwise. */
  get heading(): number { return inner(this).obs.self.heading; }
  get health(): number { return inner(this).obs.self.health; }
  get maxHealth(): number { return MAX_HEALTH; }
  get shield(): number { return inner(this).obs.self.shield; }
  get maxShield(): number { return MAX_SHIELD; }
  /** Ticks until the gun can fire again. */
  get gunCooldown(): number { return inner(this).obs.self.gunCooldown; }
  get canFire(): boolean { return this.gunCooldown === 0; }

  // ── World ─────────────────────────────────────────────────────────────────
  get tick(): number { return inner(this).obs.tick; }
  get aliveCount(): number { return inner(this).obs.aliveCount; }
  get botCount(): number { return inner(this).info.botCount; }
  /** Enemies visible this tick. Snapshots are frozen; keep them to remember. */
  get enemies(): readonly Enemy[] { return inner(this).obs.enemies; }
  /** This tick's snapshot of an enemy, if it's visible. */
  enemy(id: BotId): Enemy | undefined { return this.enemies.find((e) => e.id === id); }
  get map(): GameMap { return inner(this).map; }
  /** The shrinking zone. Outside the safe circle (center, radius) you lose health every tick. */
  get zone(): Zone { return inner(this).obs.zone; }
  /** This tick's events, for bots that prefer polling to handlers. */
  get events(): readonly GameEvent[] { return inner(this).obs.events; }
  get cpu(): CpuInfo {
    const i = inner(this);
    return { used: now() - i.cpuStart, bucket: i.bucket, perTick: 10 };
  }

  // ── Requests (standing orders, §5.2) ──────────────────────────────────────
  /** Standing orders. Writing ahead/strafe/turn here cancels goTo. */
  get request(): Request { return this.#request; }
  setForward(distance: number): void { this.#request.ahead = Math.abs(distance); }
  setReverse(distance: number): void { this.#request.ahead = -Math.abs(distance); }
  setStrafeRight(distance: number): void { this.#request.strafe = Math.abs(distance); }
  setStrafeLeft(distance: number): void { this.#request.strafe = -Math.abs(distance); }
  setTurnRight(radians: number): void { this.#request.turn = Math.abs(radians); }
  setTurnLeft(radians: number): void { this.#request.turn = -Math.abs(radians); }
  /** Speed cap in tiles/s. Infinity = no cap beyond the per-direction limits. */
  setSpeed(tilesPerSecond: number): void { this.#request.speed = tilesPerSecond; }
  /** Clear remaining ahead, strafe and turn, and cancel goTo. */
  stop(): void {
    const r = this.#request;
    r.ahead = 0;
    r.strafe = 0;
    r.turn = 0;
  }
  /**
   * Fire at a bot whenever possible, until it leaves view or you hold fire.
   * Returns whether a shot is possible right now (visible, in arc, gun ready). There's no
   * range limit, but accuracy falls off with distance: check `hitChance` before wasting a shot.
   */
  fire(target: Enemy | BotId): boolean {
    const id = typeof target === "number" ? target : target.id;
    this.#request.fire = id;
    const e = this.enemy(id);
    return !!e && this.canFire && this.inArc(e);
  }
  holdFire(): void { this.#request.fire = null; }

  // ── Helpers (built only on the API above) ─────────────────────────────────
  /**
   * Path to a point or enemy and drive there, using only turn and ahead (turning first).
   * Stays active until arrival, stop(), another goTo, or a manual ahead/strafe/turn write.
   */
  goTo(target: Vec2 | Enemy): void {
    const i = inner(this);
    const goal = "position" in target ? target.position : target;
    const sameTile = i.nav && Math.floor(i.nav.goal.x) === Math.floor(goal.x) && Math.floor(i.nav.goal.y) === Math.floor(goal.y);
    if (i.nav && sameTile) {
      i.nav.goal = { x: goal.x, y: goal.y };
      const path = i.nav.path as Vec2[] & { reached?: boolean };
      if (path.length > 0 && path.reached !== false) path[path.length - 1] = i.nav.goal;
      i.nav.active = true;
    } else {
      i.nav = { goal: { x: goal.x, y: goal.y }, path: [], active: true };
    }
    navStep(this, i);
  }

  /** Turn toward a point or enemy (its snapshot position). Cancels goTo. */
  faceToward(target: Vec2 | Enemy): void {
    const p = "position" in target ? target.position : target;
    this.#request.turn = angleDiff(this.heading, angleTo(this.position, p));
  }

  /** True while goTo is active. */
  get navigating(): boolean { return inner(this).nav?.active ?? false; }

  /** Nearest visible enemy. */
  nearestEnemy(): Enemy | undefined {
    let best: Enemy | undefined;
    for (const e of this.enemies) if (!best || e.distance < best.distance) best = e;
    return best;
  }

  /** Max speed when moving at `relAngle` (radians) relative to the heading. */
  maxSpeedToward(relAngle: number): number { return maxSpeedFor(relAngle); }
  /** Damage multiplier you'd take from a shot fired from `point`. */
  armorFrom(point: Vec2): number { return armorMultiplier(this.heading, this.position, point); }
  /** Chance your shot hits an enemy right now, from its visible fraction and distance. */
  hitChance(enemy: Enemy): number { return rifleHitChance(enemy.visibleFraction, enemy.distance); }
  /** Rifle accuracy at a distance against a fully visible target (1 out to RIFLE.accurateRange). */
  accuracyAt(distance: number): number { return rifleAccuracyAt(distance); }
  /** True if a point or enemy is inside your firing arc. */
  inArc(target: Vec2 | Enemy): boolean {
    const p = "position" in target ? target.position : target;
    return rifleInArc(this.heading, this.position, p);
  }
  /** True if your center has an unobstructed line to `point` within vision range. */
  canSee(point: Vec2): boolean {
    return distance(this.position, point) <= VISION_RANGE && hasLineOfSight(this.map, this.position, point);
  }
  /**
   * True if a point or enemy (yourself by default) is inside a circle: the zone's safe
   * circle by default, or e.g. `this.zone.next` to check where it will be.
   */
  inZone(target: Vec2 | Enemy = this.position, circle: Circle = this.zone): boolean {
    const p = "position" in target ? target.position : target;
    return insideCircle(circle, p);
  }
  /** Visible fraction of a bot at `to` from `from`, using the engine's own rules. */
  visibleFraction(from: Vec2, to: Vec2): number { return engineVisibleFraction(this.map, from, to).combat; }

  // ── Utilities ─────────────────────────────────────────────────────────────
  /** Write a line to the console (also available as console.log). */
  log(...args: unknown[]): void { writeLog(this, "log", args); }
  /** Seeded random number in [0, 1). Math.random uses the same generator. */
  random(): number { return inner(this).rng.next(); }
}

// ── Host-side functions (used by the worker, never exposed to bots) ──────────

export function formatArgs(args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === "string") return a;
      if (a instanceof Error) return a.stack ?? String(a);
      try {
        return JSON.stringify(a, (_k, v) => (typeof v === "number" && !Number.isFinite(v) ? String(v) : v));
      } catch {
        return String(a);
      }
    })
    .join(" ");
}

export function writeLog(bot: Robot, level: LogLevel, args: unknown[]): void {
  const i = inner(bot);
  if (i.logTruncated) return;
  const text = formatArgs(args);
  if (i.logs.length >= MAX_LOG_LINES || i.logBytes + text.length > MAX_LOG_BYTES) {
    i.logs.push({ level: "warn", text: "… log output truncated for this tick" });
    i.logTruncated = true;
    return;
  }
  i.logs.push({ level, text });
  i.logBytes += text.length;
}

export function attach(bot: Robot, info: MatchInfo, obs: Observation): void {
  internals.set(bot, {
    info,
    map: new GameMap(info.map),
    rng: new Rng(info.seed),
    obs,
    req: { ...obs.request },
    nav: null,
    logs: [],
    logBytes: 0,
    logTruncated: false,
    cpuStart: now(),
    bucket: 0,
  });
}

export function botRandom(bot: Robot): number {
  return inner(bot).rng.next();
}

function resetTickLogs(i: Internals): void {
  i.logs = [];
  i.logBytes = 0;
  i.logTruncated = false;
}

function callSafely(bot: Robot, label: string, fn: () => void): void {
  try {
    fn();
  } catch (err) {
    writeLogUnbounded(bot, "error", `${label}: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
  }
}

function writeLogUnbounded(bot: Robot, level: LogLevel, text: string): void {
  inner(bot).logs.push({ level, text });
}

export interface TickOutcome {
  readonly request: Request;
  readonly logs: LogLine[];
}

export function runStart(bot: Robot): LogLine[] {
  const i = inner(bot);
  resetTickLogs(i);
  i.cpuStart = now();
  callSafely(bot, "onStart", () => bot.onStart());
  return i.logs;
}

/** Run one tick: goTo steering, event handlers in order, then onTick (§5.2). */
export function runTick(bot: Robot, obs: Observation, bucket: number): TickOutcome {
  const i = inner(bot);
  i.obs = obs;
  i.req = { ...obs.request };
  i.bucket = bucket;
  i.cpuStart = now();
  resetTickLogs(i);

  if (i.nav?.active) callSafely(bot, "goTo", () => navStep(bot, i));

  const events = [...obs.events].sort((a, b) => PRIORITY.get(a.type)! - PRIORITY.get(b.type)!);
  for (const event of events) {
    const entry = EVENT_HANDLERS[PRIORITY.get(event.type)!]!;
    const [, name, payload] = entry;
    const handler = (bot as unknown as Record<string, (arg?: unknown) => void>)[name];
    callSafely(bot, name, () => handler?.call(bot, (payload as (e: GameEvent) => unknown)(event)));
  }
  callSafely(bot, "onTick", () => bot.onTick());
  return { request: { ...i.req }, logs: i.logs };
}

export function runEnd(bot: Robot, result: MatchEnd): LogLine[] {
  const i = inner(bot);
  resetTickLogs(i);
  callSafely(bot, "onEnd", () => bot.onEnd(result));
  return i.logs;
}

/** One tick of goTo steering. Writes the request directly, so it doesn't cancel itself. */
function navStep(bot: Robot, i: Internals): void {
  const nav = i.nav;
  if (!nav) return;
  const pos = i.obs.self.position;
  const heading = i.obs.self.heading;

  const finalPoint = nav.path.at(-1) ?? nav.goal;
  if (distance(pos, nav.goal) < ARRIVE_DISTANCE || (nav.path.length === 1 && distance(pos, finalPoint) < ARRIVE_DISTANCE)) {
    nav.active = false;
    i.req.ahead = 0;
    i.req.turn = 0;
    return;
  }

  // Advance past reached waypoints, then skip any we can walk straight past.
  while (nav.path.length > 1 && distance(pos, nav.path[0]!) < 0.35) nav.path.shift();
  while (nav.path.length > 1 && canWalkStraight(i.map, pos, nav.path[1]!)) nav.path.shift();

  // Recompute when there's no path or we've strayed from it.
  if (nav.path.length === 0 || !canWalkStraight(i.map, pos, nav.path[0]!)) {
    const path = findPath(i.map, pos, nav.goal);
    if (!path || path.length === 0) {
      nav.active = false;
      i.req.ahead = 0;
      i.req.turn = 0;
      writeLog(bot, "warn", [`goTo: no path from here`]);
      return;
    }
    if (!path.reached && !nav.warned) {
      nav.warned = true;
      const end = path.at(-1)!;
      writeLog(bot, "warn", [`goTo: (${nav.goal.x.toFixed(1)}, ${nav.goal.y.toFixed(1)}) can't be reached; heading to (${end.x.toFixed(1)}, ${end.y.toFixed(1)}) instead`]);
    }
    nav.path = path;
    while (nav.path.length > 1 && canWalkStraight(i.map, pos, nav.path[1]!)) nav.path.shift();
  }

  const wp = nav.path[0]!;
  let remaining = distance(pos, wp);
  for (let k = 1; k < nav.path.length; k++) remaining += distance(nav.path[k - 1]!, nav.path[k]!);

  const err = angleDiff(heading, angleTo(pos, wp));
  i.req.turn = err;
  if (Math.abs(err) > TURN_IN_PLACE) {
    i.req.ahead = 0;
  } else {
    // Ask for just enough distance that braking holds the speed to forward max × cos(error).
    const v = SPEED_FORWARD * Math.cos(err);
    i.req.ahead = Math.min(remaining, (v * v) / (2 * DECELERATION));
  }
  i.req.strafe = 0;
}

# Roboscript — Design Document

_Status: draft · last updated 2026-12-08 (rev 4) · scope: Milestone 1 in detail, later milestones as vision only_

Items marked **[Proposed]** are suggestions not yet agreed. Items marked **[Open]** need a decision before or during M1. Every number is a starting value to be tuned in playtesting; all of them live in one engine constants file.

---

## 1. Overview

Roboscript is a free-for-all battle royale between bots scripted in JavaScript or TypeScript. Each player builds one ladder bot, and 8–10 bots fight in an arena until one is left standing. Players write and test bots in the browser, enter them in ranked matches that run on the server, and watch the replays afterward.

## 2. Design principles

- **Simple core, optional depth.** Like Screeps: every mechanic works with one or two API calls and rewards further optimization in code. Mechanics beyond the basics are optional. A bot that ignores them still works; a bot that uses them well has a clear edge.
- **Helpers give beginners strong defaults** (`goTo`, `nearestEnemy`, and so on). Advanced players replace them with their own logic.
- **Predictable combat.** No Robocode-style statistical aiming or dodging. Aiming is effectively solved; skill shows in *where*, *when*, and *who* to fight.
- **Separate resources.** Health, shield, and (later) ammo and others each have their own role.
- **Bots only know what they can see.** The engine never hands a bot the full game state. Scouting and memory are real mechanics.

## 3. What changes from v1

v1 (`C:\Users\Jordan\roboscript`, now `roboscript-v1`) followed Robocode too closely. Inferred from comparing v1's code to this design (edit as needed):

| Area | v1 | v2 |
|---|---|---|
| Bot programming model | Async coroutines (`await this.move(100)`), plus event callbacks | One synchronous request per tick, filled out by a persistent class instance (Screeps-style) |
| Skill focus | Gun and body headings, bullet power, predictive aiming | Positioning, facing, cover, target selection, timing |
| Movement | Tank: drive forward or back along the body heading; separate gun turret | Body heading with a turn rate, movement in any direction at a speed set by the angle to the heading; no turret (§4.3) |
| Weapons | Travelling bullets with variable power | Weapon categories with distinct roles; M1 has one hitscan rifle |
| Terrain | Polygon obstacles | Tile map with continuous movement |
| Bot code | One file, JS only | Multi-file modules, JS or TS, user-defined folder structure |
| Editor help | Hand-written autocomplete list | Typed API (`.d.ts`) with real type checking |
| Tick rate | 30 TPS | 15 TPS |
| Rating | Pairwise Elo (K=32) | OpenSkill or TrueSkill (later milestone) |
| Server sandbox | `worker_threads` + Node `vm`; bot code can escape it (§6) | Real isolation, e.g. `isolated-vm` (later milestone) |

**Kept from v1:** the pnpm monorepo split into engine, client, and server; one Web Worker per bot with a tick deadline and termination after repeated stalls; a shield that regenerates after a delay; a shrinking zone; replays as keyframes plus events.

---

## 4. Game rules (M1)

### 4.1 Ticks

- **15 ticks per second** of game time. A 2–5 minute match is 1,800–4,500 ticks.
- Tuning is in seconds, not ticks (`constants.ts` derives tick counts), so the tick rate only sets how often bots think.
- **Scale (prototype, 2026-12-08):** Roboscript aims at the strategic end of the arena-to-battle-royale spectrum, but compressed into 3–5 minutes. Scale is set by ratios measured in bot widths (0.8 tiles): fights at about 40 widths (accurate range 30 tiles), vision about 3× that (96 tiles), and a map about 4× the vision (384×384), so most of the map is unknown at any moment.
- **Pacing** is measured with `pnpm sim` (`scripts/sim.mjs`), which plays seeded headless matches (`--no-zone` turns the zone off for comparison).
  - Before the zone and with 6 damage per hit, ten example bots lasted a median of about 4 minutes, and about a third of matches reached the 5-minute limit with survivors that never met.
  - **With the zone (§4.8) and 12 damage (2026-12-09):** a median of about 2.5 minutes, with half the lobby gone by about 1 minute. The example bots move early and rarely die to the zone itself; it mostly herds them together and guarantees an end.
- The simulation runs as fast as the bots allow. Playback speed is separate from simulation speed: the local arena buffers ticks ahead of the viewer.
- **Order of each tick:**
  1. Build each living bot's observation (what it can see this tick).
  2. Send every bot its observation and collect its request, within the time limit.
  3. Apply turning and movement from the standing request (§5.2): use up the remaining `turn`, `ahead` and `strafe` amounts within the turn-rate, speed and acceleration limits, then resolve collisions.
  4. Recompute visibility at the new positions.
  5. Resolve fire against the new positions, all simultaneously. Each shot rolls to hit against the shared match random number generator, in a fixed order sorted by bot id.
  6. Apply damage, shields, and deaths, all simultaneously.
  7. Record events and the replay frame.
- Shots resolve *after* movement, so stepping behind a wall works on the same tick. Because damage is simultaneous, two bots can kill each other on the same tick.

### 4.2 Map

- A rectangular grid of square tiles. Positions are continuous, measured in tile units (1.0 = one tile edge).
- **M1 tile types:**
  - **Floor.**
  - **Wall:** blocks movement, sight, and fire.
  - **Cover:** blocks movement, does not block sight, and partly protects bots behind it (§4.5).
- Every bot knows the full terrain from tick 0.
- M1 maps are **generated** (`engine/src/mapgen.ts`) from a name, a seed and a few density knobs.
  - **Features:** walled buildings with doorways, free-standing walls, solid blocks, organic rock formations with rubble cover, cover clusters, and optionally a city grid of blocks and streets.
  - **Layout:** a smooth random density field splits the map into **patches** (where buildings, walls, rocks and blocks go) and **open ground** (`openGround`, 30% by default, with a quarter of the usual cover). On a city grid, blocks on open ground become parks. This gives each map towns and fields rather than even noise.
  - **No symmetry (2026-12-09):** maps are drawn whole, so some spawns start better placed than others, for example in a town rather than a field. Spawns are shuffled every match, which evens that out over many matches, and with ten bots and a random zone a single match was never fair anyway. Earlier versions mirrored one quadrant eight ways.
  - **Spawns:** 12 on a ring around the center (about 85 tiles apart), at a random rotation and slightly jittered. Unreachable floor is filled in, and layouts are retried until no spawn can see another. On open maps, short walls beside each spawn block the line to its neighbours.
  - **Size:** **384×384**. Small text maps (`parseMap`) still work for tests and duels.
  - **The five maps:** **Outskirts** (a bit of everything, with open fields), **Old Town** (dense buildings, little open ground), **Badlands** (open ground and rock formations, long sightlines), **Downtown** (a city grid of streets, buildings and parks), and **Trenches** (long walls forming lanes, with heavy cover). Hand-made maps are planned for later.
  - Spawns are close enough (about 85 tiles, inside the 96-tile vision range) that on the open maps neighbours often see each other within a few seconds of moving off their spawns.

### 4.3 Bots and movement

- A bot is a circle of radius **0.4 tiles**, so it fits through a one-tile corridor.
- Each bot has a body **heading** that turns at up to **120°/s** (8° per tick).
- Movement is requested **relative to the body**, as amounts still to complete (§5.2):
  - `ahead`: distance forward (+) or backward (−).
  - `strafe`: distance to the right (+) or left (−).
  - `turn`: angle clockwise (+) or counterclockwise (−).
  - `speed`: an optional speed cap.
- Turning and moving are independent, so a bot can strafe while facing an enemy.
- When `ahead` and `strafe` are both set, the bot moves diagonally. The speed limit uses the angle of that diagonal, and each axis uses up its share of the distance.
- Forward and sideways rotate with the body, so turning while moving makes the path curve (as in Robocode).
- The engine brakes so each remaining amount runs out exactly, with no overshoot.
- **Max speed depends on the angle between the direction of travel and the heading:**
  - **5 tiles/s** straight ahead.
  - **3.5 tiles/s** sideways (strafing).
  - **2.5 tiles/s** backward.
  - Speeds in between follow a smooth curve.
- **Acceleration:** reaches full speed from a standstill in about **0.5 s**. Braking is faster than accelerating.
- **Why facing matters (the optional depth):**
  - **Front armor.** Damage taken is multiplied by the angle of the shot relative to the heading: **×0.8** from the front (within ±45°), **×1.0** from the sides, **×1.25** from behind (within ±45° of the rear).
  - In a free-for-all, facing one enemy turns your back to the others.
  - Backing away while still facing an enemy is safer but slower.
  - Peeking out of cover means strafing sideways while facing out, then turning back.
- **The simple path:** the `goTo` helper (§5.5) uses only `turn` and `ahead`. It turns toward the next point on its path and drives forward, never strafing or reversing. It ignores enemies, so a beginner's bot works but often shows its sides and back. Taking manual control of `ahead`, `strafe`, `turn` and `speed` together is how advanced bots get the edge.
- **Firing arc.** Weapons fire only at targets within their arc around the heading (§4.6). Facing decides who you can shoot, not just how much damage you take.
- Vision is **360°** regardless of heading. Facing affects movement, armor and firing, never sight.
- **Collisions:**
  - Against walls and cover: the bot stops at the surface, the remaining `ahead` and `strafe` are cleared, and `onCollision` fires. Otherwise a bot would keep pushing into a wall forever.
  - Between bots: circles are pushed apart symmetrically. Both bots' remaining `ahead` and `strafe` are cleared, and both get `onCollision`. There is no ram damage in M1.

### 4.4 Visibility

- Each pair of bots has a **visible fraction** `v` between 0 and 1: how much of the target the observer can see.
  - Computed by casting rays from the observer's center to K sample points (e.g. 9) spread across the target's diameter, perpendicular to the line between them.
  - Rays stop at walls.
- **Visibility is not symmetric.** A bot standing back from a corner sees more of a bot hugging the corner than that bot sees of it. This is intended: it rewards good positioning.
- A bot is **seen** if `v > 0` and its center is within the **vision range of 96 tiles**, about 3× the rifle's accurate range of 30. Walls limit sight much more often than distance does, and bots can watch fights they are not in.
- Observations contain only bots that are seen this tick, with their position, velocity, heading, and `v`. Enemy health and shield are **hidden**, to be revisited later. Bots that are not seen don't appear at all. Remembering them is the bot's own job.

### 4.5 Cover

Cover is one-sided and only reduces fire. It gets the one-sidedness from geometry alone, with no facing direction:

- A ray that passes through a cover tile is **partly blocked**, counting as only `1 − COVER_BLOCK` (start at 0.6 blocked), but only if:
  - the cover tile is within `COVER_REACH` (1.5 tiles) of the **target**, and
  - it is **not** within `COVER_REACH` of the **shooter**.
- What this produces:
  - **Hugging cover protects you, and your own cover never hurts your shots.** A bot behind cover against a bot in the open gets the advantage.
  - **Two bots in cover facing each other are both protected.** This is the "battle it out or run for better cover" decision.
  - **A cover tile in the middle of a field protects no one** unless a bot is standing at it.
  - **Two bots on opposite sides of the same low wall ignore it** and brawl at point-blank range.
- Cover never hides a bot. It only affects the visible fraction used for combat; whether a bot is seen depends on walls alone.
- Wall corners and cover stack. Partial wall occlusion and cover both feed into the same `v`.

### 4.6 Combat: M1 rifle

The M1 weapon is deliberately the simplest possible. Later weapon categories are described in §11.

- **Hitscan with perfect tracking.** The bot names a target in its request (`fire`, §5.2). The rifle fires whenever that target is seen, inside the firing arc, and the weapon is off cooldown.
- **No hard range:** anything in view (up to 96 tiles) can be shot at, but accuracy falls off with distance (below). Cooldown **1.25 s** (19 ticks). Damage **12** per hit, the same at any distance (doubled from 6 on 2026-12-09 to halve the time to kill).
- **Firing arc: ±45°** around the heading (90° total). This matches the front-armor cone, so the bot you're shooting is also the one your armor faces.
  - Shooting one enemy while another flanks you is a real trade-off.
  - Strafing while shooting works.
  - Running away while shooting doesn't.
  - The arc is a property of each weapon. Later weapons can use a narrower arc (beams), a wider one (burst weapons), or none at all (lock-on missiles).
- **Accuracy from distance (decided 2026-12-08):** 100% out to **30 tiles**, then `1 / (1 + ((d − 30) / 15)³)`. It falls off sharply but never reaches zero, so pot shots at a fleeing bot or from far away stay possible but rarely land. Distance accuracy is the only range mechanic; the earlier damage fall-off was dropped so range isn't penalized twice.

  | Distance | ≤30 | 37.5 | 45 | 52.5 | 60 | 75 | 96 |
  |---|---|---|---|---|---|---|---|
  | Accuracy | 100% | 89% | 50% | 23% | 11% | 4% | 1% |

  Tunable with `RIFLE.accurateRange` (30), `halfAccuracyRange` (45) and `accuracyFalloff` (the exponent, 3).
- **Accuracy from visibility:** `2v / (1 + v)`:

  | Visible | 100% | 75% | 50% | 25% | 10% |
  |---|---|---|---|---|---|
  | Hit chance | 100% | 86% | 67% | 40% | 18% |

  A half-hidden bot is still easy to hit; a bot with only a quarter showing is noticeably harder. The curve family `(1+a)v / (1+av)` can be tuned with `a`.
- **Hit chance** is the product of the two: a half-hidden bot at 45 tiles is hit 67% × 50% = 33% of the time.
- **Random hits (decided, for now).** Each shot is a seeded roll against the hit chance. A miss deals no damage, but it still triggers the cooldown and is reported to both the shooter and the target.
  - Fallback if playtests show too much noise in results: every shot deals `damage × p` with no roll.
- Damage from a hit is then scaled by the target's front armor (§4.3).

### 4.7 Health and shield

- **Health: 100.** Lost damage is permanent in M1; there are no heals until pickups exist.
- **Shield: 30.** Absorbs damage before health. After **5 s** without taking damage it regenerates at **10 per second** (full in 3 s).
- Overflow damage carries through: a hit that breaks the shield applies the rest to health.
- Called **shield** in the API, not "energy," so the name stays free for a later resource.
- **Shield-break cue:** when a shield breaks, every bot that can see the target receives an event (§5.3). It's the only outward sign of an enemy's health.
- Rough time to kill within 30 tiles, every hit landing, shooting at the side: 130 effective HP takes 11 hits, about 13 s. Against the front armor it's 14 hits (about 16 s); into the back, 9 hits (10 s).
  - Doubling damage rather than fire rate keeps the number of shots, rolls and decisions per second the same; each hit just matters more. With 11 hits to a kill, luck still averages out over a fight.

### 4.8 End of match

- The last bot standing wins. Placement is reverse order of elimination; bots eliminated on the same tick share a placement.
- If the last bots die on the same tick, they share first place.
- The local arena also has a **tick limit** (default 4,500 ticks = 5 min) and ranks survivors by remaining HP + shield. The zone closes well before it.

**The shrinking zone (`engine/src/zone.ts`, added 2026-12-09):**

- A **safe circle** that shrinks in stages. Outside it, a bot loses health every tick. Zone damage **goes straight to health**: the shield doesn't absorb it, and it doesn't hold up shield regeneration.
- **Each stage:** its circle (`next`) is announced, the safe circle waits, then shrinks onto it at a steady rate. Stages are tuned in seconds in `ZONE_STAGES` (constants.ts), with radii as fractions of half the map's longer side:

  | Stage | Announced | Wait | Shrink | Radius (384 map) | Damage outside |
  |---|---|---|---|---|---|
  | 1 | 0:00 | 70 s | 20 s | 154 | 2/s |
  | 2 | 1:30 | 50 s | 15 s | 90 | 3/s |
  | 3 | 2:35 | 35 s | 10 s | 44 | 5/s |
  | 4 | 3:20 | 25 s | 8 s | 17 | 8/s |
  | 5 | 3:53 | 20 s | 7 s | 0 | 12/s |

  At 4:20 the circle is closed (radius 0), so nobody is safe and the match ends within about 8 s.
- **Long waits, quick shrinks (2026-12-09):** the edge moves at about 2.5–6 tiles/s, around a bot's top speed of 5. A bot that leaves when the circle is announced makes it easily, and one that waits for the edge to reach it doesn't, so deciding when to move matters. The first version shrank slowly (under 3 tiles/s) over half of each stage, and anyone could simply walk ahead of it.
- **Where the circles go:** the first starts covering the whole map. Each circle lies inside the last and is centered on a walkable tile, uniformly at random, so the last one is a spot a bot can stand on. Circles may **hang off the map's edge**, so the zone can land far from some spawns: a bot in the wrong corner has a long way to go, and has to read the zone and plan a route rather than walk to the middle. Centers come from the match seed on a separate random stream, so the zone doesn't change combat rolls.
- **What bots know:** only the current stage. `this.zone` gives the safe circle (`center`, `radius`), the `next` circle, the `phase` (`waiting`, `shrinking`, `closed`), `ticksLeft` until the phase changes, `damagePerSecond`, and `stage`. `onZoneAnnounced(zone)` fires when each stage begins, including tick 0. `inZone(pointOrEnemy?, circle?)` checks a point against the safe circle, or against `zone.next`.
- **Zone deaths** have no killer.
- **In the arena:** the area outside the safe circle is tinted, the next circle is dashed, the toolbar shows the stage and countdown, and the inspector warns when the followed bot is outside.

---

## 5. Bot API (M1)

_API status: in progress (rev 3). A hybrid: a Robocode-like surface (a tank you steer, events you react to) on a Screeps-like execution model (a persistent instance, a request per tick, a CPU bucket, helpers you can replace)._

**Three layers:**
1. **Request:** the raw setters.
2. **Helpers:** strong defaults (`goTo`, `faceToward`, `nearestEnemy`) built only on layer 1 and on public observation data.
3. **Player code:** replaces any helper it outgrows.

Helpers get no privileged access, so anything a helper does, a player can do better.

### 5.1 The Robot class

- A bot is **a module whose default export is a class extending the abstract class `Robot`**.
  - Every lifecycle method and event handler, `onTick` included, is an empty method on the base class; the player overrides only what they need.
  - A bot can be driven entirely by events, using standing orders (§5.2). Monaco's autocomplete inside the class body lists them all.
- The instance is created once per match and kept alive for the whole match. Nothing persists between matches.
- **Memory is entirely the player's job.**
  - `this.enemies` holds only what is visible *this tick*.
  - Each `Enemy` is a fresh, frozen snapshot stamped with the tick it was taken on.
  - Keeping a snapshot *is* remembering it. A stored snapshot never updates; it is simply the last-known state.
- **Lifecycle:** `onStart()` runs once before tick 0 (separate 1 s budget). `onTick()` runs every tick, after events. `onEnd(result)` runs once.

### 5.2 Tick phases and the request

1. The engine resolves tick N (§4.1).
2. On tick N+1 the runtime updates every getter, then calls **event handlers** in a fixed order (§5.3), then **`onTick()`**.
3. Handlers and `onTick` write to the same request, and **may issue actions**. A bot can be mostly reactive, with only a little logic in `onTick`. Because `onTick` runs last, it has the final say within a tick.
4. Handlers and `onTick` share the tick's CPU budget. An exception in a handler is logged and the remaining handlers still run. Whatever was set before the exception stays.

**The request is a set of standing orders.** Reactive bots need actions that last longer than one tick. If `onHitBy` says "strafe left," the bot shouldn't stop on the next tick just because nothing happened then.

```ts
interface Request {
  ahead: number;         // remaining distance (tiles): + forward, − backward. Infinity = keep going
  strafe: number;        // remaining distance (tiles): + right, − left
  turn: number;          // remaining angle (radians): + clockwise, − counterclockwise
  speed: number;         // speed cap (tiles/s), default = max; the limit by direction (§4.3) still applies
  fire: BotId | null;    // fire at this bot whenever possible (see below)
  // reserved for later milestones: fireSecondary, useItem, reload
}
```

- **`this.request` can be read and written directly.** Each tick the engine counts `ahead`, `strafe` and `turn` down toward zero, so reading them shows what's left. The same object is what crosses between the worker and the engine, and what the inspector panel displays.
- **Convenience setters write into the same fields:** `setForward(d)`, `setReverse(d)`, `setStrafeLeft(d)`, `setStrafeRight(d)`, `setTurnLeft(a)`, `setTurnRight(a)`, `setSpeed(v)`, `fire(target)`, `holdFire()`, `stop()` (clears `ahead`, `strafe` and `turn`).
- **Writing replaces; it never adds.** Within a tick, the last write to a field wins. Signed axes mean opposite directions can't conflict: forward 10 plus reverse 20 is simply `ahead: -10`. Adding is explicit: `this.request.ahead += 5`.
- **Impossible actions are ignored.** Firing on cooldown, outside the firing arc, or at a target that isn't visible does nothing. In the test arena the console shows a dim note (e.g. `fire ignored: target 62° outside arc`); ladder matches stay silent. A target outside the arc **stays** the standing `fire` order, so the gun fires as soon as the bot turns to face it.
- **`fire` is a standing order:** keep shooting this bot whenever the gun is ready and the target is visible and in the arc. It **clears itself when the target leaves view** (alongside `onEnemyLost`), so a bot never resumes firing at someone without deciding to.
- **Helpers are just writers.** `goTo` rewrites `ahead` and `turn` every tick while it's active. `faceToward` sets `turn` once.
- **An overrun tick** (§5.6) discards that tick's changes, and the previous standing orders continue.

### 5.3 Events

**How events work.** Adding an event later is just one entry in a registry, so the system has to be solid even with a short list.

- **An event is a plain, frozen data object** with a `type` field. All events form one `GameEvent` union type.
- **Each event type is defined by:**
  - a **recipient rule**: who receives it (you only, the shooter, or every bot with line of sight to where it happened);
  - a **handler name** (`onHitBy`, ...) and its default no-op;
  - a **dispatch priority**.
- **The engine** emits each tick's events, already filtered per recipient.
- **The runtime** dispatches each bot's events in priority order, and also exposes them as `this.events`. A Screeps-style bot can ignore handlers and read events inside `onTick`; handlers are just a convenience layer over the event data.
- **Adding an event means:**
  1. Add it to the union type.
  2. Emit it in the engine.
  3. Register its recipient rule, handler name and priority.
  4. Add the default no-op handler.

  Existing bots keep working, because a handler they don't define is a no-op.
- **Visual cues** are delivered to every bot that can see where the cue happened at resolution time (`v > 0` and within vision range). An event about another bot carries a `byYou` flag where relevant.

**M1 events, in dispatch order:**

| # | Handler | Received by | Payload |
|---|---|---|---|
| 1 | `onEnemySpotted(enemy)` | Observer | Snapshot; the enemy is visible now but wasn't last tick |
| 2 | `onEnemyLost(enemy)` | Observer | The last snapshot before the enemy left view |
| 3 | `onHitBy(e)` | Victim | `attackerId`, `from` (the attacker's position), `angle`, `damage`, `shieldDamage`, `healthDamage` |
| 4 | `onMissedBy(e)` | Victim | `attackerId`, `from`, `angle`. Being shot at still reveals where the attacker is. |
| 5 | `onShieldBroken(e)` | Self | `overflow` (damage that went through to health) |
| 6 | `onShieldRestored()` | Self | Shield fully regenerated |
| 7 | `onShotHit(e)` | Shooter | `target` (snapshot), `damage` (nominal, after armor), `hitChance`. **Not** split into shield and health damage. |
| 8 | `onShotMissed(e)` | Shooter | `target`, `hitChance` |
| 9 | `onEnemyShieldBroken(e)` | Everyone who sees the target | `enemy`, `byYou`, plus `attackerId` if the attacker is also visible |
| 10 | `onEnemyDestroyed(e)` | Everyone who sees it, including the killer | `enemy`, `byYou` |
| 11 | `onCollision(e)` | Self | `with: "wall" \| "cover" \| BotId`, `at` |
| 12 | `onZoneAnnounced(zone)` | Everyone | The zone (§4.8) as the stage begins; `zone.next` is the new circle. Also on tick 0. |

**The shield-break cue** is the main information channel about enemy health, like Apex's shield-break marker.
- Health and shield values stay hidden (§4.4). The cue, together with the player's own records of hits landed, lets a bot *estimate* an enemy's health.
- The estimate is deliberately imperfect:
  - The enemy may have been damaged earlier, out of view.
  - Its shield may have regenerated while unseen.
  - Front armor changes the actual damage from each hit.
- Because bystanders also see the cue, a bot watching two others fight can tell when one has lost its shield, and step in at the right moment.
- **Later:** a range-based *audio* version of the cue, part of the noise mechanic in §11.

### 5.4 API reference (what the player sees in `roboscript.d.ts`)

```ts
export declare abstract class Robot {
  // ── Lifecycle ─────────────────────────────────────────────
  onStart(): void;
  onTick(): void;
  onEnd(result: MatchResult): void;          // placement, kills, ticks survived

  // ── Events (before onTick, in the order in §5.3) ──────────
  onEnemySpotted(enemy: Enemy): void;
  onEnemyLost(enemy: Enemy): void;
  onHitBy(e: HitByEvent): void;
  onMissedBy(e: MissedByEvent): void;
  onShieldBroken(e: ShieldBrokenEvent): void;
  onShieldRestored(): void;
  onShotHit(e: ShotHitEvent): void;
  onShotMissed(e: ShotMissedEvent): void;
  onEnemyShieldBroken(e: EnemyShieldBrokenEvent): void;
  onEnemyDestroyed(e: EnemyDestroyedEvent): void;
  onCollision(e: CollisionEvent): void;
  onZoneAnnounced(zone: Zone): void;

  // ── Own state (read-only) ─────────────────────────────────
  get x(): number;  get y(): number;  get position(): Vec2;
  get velocity(): Vec2;  get speed(): number;
  get heading(): number;
  get health(): number;  get maxHealth(): number;
  get shield(): number;  get maxShield(): number;
  get gunCooldown(): number;                 // ticks until the gun can fire again
  get canFire(): boolean;

  // ── World (read-only) ─────────────────────────────────────
  get tick(): number;
  get aliveCount(): number;
  get enemies(): readonly Enemy[];           // visible this tick only
  enemy(id: BotId): Enemy | undefined;       // this tick's snapshot, if visible
  get map(): GameMap;
  get zone(): Zone;                          // safe circle, next circle, phase, ticksLeft (§4.8)
  get events(): readonly GameEvent[];        // this tick's events, for polling
  get cpu(): CpuInfo;                        // { used, bucket, perTick }

  // ── Requests ──────────────────────────────────────────────
  get request(): Request;                    // standing orders, read/write (§5.2)
  setForward(d: number): void;  setReverse(d: number): void;
  setStrafeLeft(d: number): void;  setStrafeRight(d: number): void;
  setTurnLeft(a: number): void;  setTurnRight(a: number): void;
  setSpeed(v: number): void;
  stop(): void;                              // clears ahead, strafe and turn
  fire(target: Enemy | BotId): boolean;      // standing order; false if it can't fire right now
  holdFire(): void;

  // ── Helpers ───────────────────────────────────────────────
  goTo(target: Vec2 | Enemy): void;          // standing navigation order (§5.2)
  faceToward(target: Vec2 | Enemy): void;
  nearestEnemy(): Enemy | undefined;
  // more in §5.5

  log(...args: unknown[]): void;
  random(): number;                          // seeded; Math.random is replaced by the same thing
}

export interface Enemy {                      // frozen snapshot
  readonly id: BotId;
  readonly tick: number;                      // when this snapshot was taken
  readonly position: Vec2;
  readonly velocity: Vec2;
  readonly heading: number;
  readonly visibleFraction: number;
  readonly distance: number;                  // from you, at `tick`
}
```

**Example: a mostly reactive bot that tracks estimated enemy health**

```ts
import { Robot, Enemy, BotId } from "roboscript";

const FULL = 130; // shield + health; the bot assumes enemies start full

export default class Opportunist extends Robot {
  seen = new Map<BotId, Enemy>();            // the bot's own memory
  estHp = new Map<BotId, number>();          // a guess, not the truth
  target?: BotId;

  override onEnemySpotted(e: Enemy) {
    if (!this.estHp.has(e.id)) this.estHp.set(e.id, FULL);
    if (this.target === undefined) this.target = e.id;
  }

  override onShotHit(e) {
    this.estHp.set(e.target.id, (this.estHp.get(e.target.id) ?? FULL) - e.damage);
  }

  override onEnemyShieldBroken(e) {
    // The shield just broke, so at most 100 health remains, and maybe less.
    const est = Math.min(this.estHp.get(e.enemy.id) ?? FULL, 100);
    this.estHp.set(e.enemy.id, est);
    if (!e.byYou && e.enemy.distance < 12) this.target = e.enemy.id; // move in on someone else's fight
  }

  override onHitBy(e) {
    if (this.shield === 0 && this.health < 40) this.goTo(this.safestNearbyCover(e.from));
  }

  override onTick() {
    for (const e of this.enemies) this.seen.set(e.id, e);
    const t = this.target !== undefined ? this.enemy(this.target) : undefined;
    if (t) { this.faceToward(t); this.fire(t); } // fire persists until t leaves view
  }

  safestNearbyCover(threat) { /* the player's own logic */ }
}
```

### 5.5 Helpers (strong defaults, each replaceable)

| Helper | Description |
|---|---|
| `goTo(pointOrEnemy)` | A* pathfinding on the tile grid, allowing for bot radius. Uses **only `turn` and `ahead`**, with turning first (below). Accurate enough, not perfect. Stays active until arrival, `stop()`, another `goTo`, or a manual write to `ahead`, `strafe` or `turn` |
| `faceToward(pointOrEnemy)` | Sets `turn` to the shortest angle from the current heading to the target (an enemy snapshot gives its position at that tick). Facing a moving target means calling it every tick |
| `nearestEnemy()` | Nearest *visible* enemy |
| `maxSpeedToward(angle)`, `armorFrom(point)` | Expose the movement and armor formulas |
| `hitChance(enemy)` (visibility × distance), `accuracyAt(distance)`, `inArc(pointOrEnemy)` | Expose the combat formulas and the firing arc so bots can reason about trades |
| `canSee(point)`, `visibleFraction(from, to)` | The engine's own line-of-sight code, for planning and finding cover |
| `inZone(pointOrEnemy?, circle?)` | Inside the zone's safe circle (yourself by default), or inside another circle such as `this.zone.next` |
| `distance`, `angleTo`, vector helpers | Exported from `roboscript` |

**How `goTo` steers (turning first):**
- Each tick it takes the angle error to the next waypoint and sets `turn` to that error.
- It scales `ahead` by how well the bot is lined up:
  - More than about 60° off: turn in place (`ahead` = 0).
  - Less than that: drive forward with `ahead` scaled by `cos(error)`, turning and moving at the same time.
- The result is clean corners and no wide swings past doorways. It's deliberately not optimal: it never strafes or reverses, and it slows down for every turn. A player's own movement code can work out the best mix of `ahead`, `strafe`, `turn` and `speed`.

Helpers are ordinary code running on the bot's own CPU budget. A bot that writes its own pathfinding gets the same access to terrain that `goTo` has.

### 5.6 Limits

**CPU bucket (decided).** This works because the simulation never has to keep up with real time.

- Every tick the bucket gains **10 ms**, up to a cap of **500 ms**. The bucket starts full. `onStart` has its own separate **1 s** budget.
- `onTick`'s time is measured inside the worker and taken out of the bucket. A bot using 3 ms a tick banks 7 ms; a fight can then spend a large chunk at once.
- **Overruns:**
  - If a tick costs more than the bucket holds, that tick's changes are thrown away (standing orders continue, no fire) and the bucket drops to 0.
  - Synchronous code can't be interrupted short of terminating the worker. So if a tick hasn't replied within **2 s** of wall-clock time, the worker is terminated and the bot is eliminated as a death.
- **Timer precision:** browsers make `performance.now()` coarser unless the page is cross-origin isolated (COOP/COEP headers). Serve the app cross-origin isolated so the bucket accounting is precise.
- **Later (server):** measure CPU time in the isolate itself (`isolated-vm` reports it), rather than trusting the bot's own process.
- **Exceptions:** an exception in a handler or `onTick` is logged with a source-mapped stack trace (§5.2). Exceptions don't eliminate a bot on their own.
- **Logs:** at most 20 lines and 4 KB per tick per bot; anything beyond is cut off with a marker.

---

## 6. Execution and sandbox (M1, local only)

- **One Web Worker per bot.** The worker holds the bundled bot code and the `Robot` runtime. Each tick it receives an observation message and replies with a request.
- The **engine** is a pure TypeScript package with no DOM and no Node dependencies, so the browser and the future server run the same code.
- Bot code has no access to `fetch`, `importScripts`, IndexedDB, or other network and storage APIs inside the worker. These are removed before the bot code loads. This is defense in depth: in M1 every bot is the player's own code or a built-in example.
- **Determinism:** randomness is seeded per match and per bot. Replays and test runs are not re-simulated from inputs, because time-limit outcomes vary and floating-point math can differ between JS engines. A replay is a record of what happened.
- **Later (server):** run bots in `isolated-vm` or a similar real isolate. v1's approach is not safe, and the worker thread doesn't make it so:
  - v1 ran bot code in Node's `vm` inside a `worker_threads` worker, and passed host functions into the context (`console.log`, the `RobotRuntime` class).
  - A worker thread shares its process with the server, so it isn't a security boundary.
  - Bot code can call `console.log.constructor("return process")()` to get the real `process` object, and from there the file system and the network. This was checked on 2026-12-07 with a script that copies v1's setup.
  - Node's documentation says plainly that `vm` is not a security mechanism.
  - A browser Web Worker running your own code in your own tab is a different situation; that part of v1 was fine.

## 7. Workspace and build

- **Virtual file system** in IndexedDB: folders and `.ts`/`.js` files, organized however the player likes. Changes save automatically, debounced by about 500 ms.
- **Build:** `esbuild-wasm` bundles the bot from its entry file into one script. Allowed imports:
  - relative imports within the workspace;
  - the `roboscript` API module.
  - No npm packages.

  TypeScript is stripped, not type-checked, at build time. Type errors appear in the editor but don't block a run.
- **Finding bots:** the bot picker lists files that look like `export default class X extends …`. When a bot is chosen, it's built and checked in a worker (`prototype instanceof Robot`), so classes that extend `Robot` through an intermediate base class also work.
- **Example bots** ship read-only and can be copied into the workspace.

## 8. UI (M1)

### 8.1 Layout

- Two panes side by side: **code** and **arena**, split by a **draggable divider**. The code pane starts at ¼ of the width. Neither pane goes below 260 px, and the split is remembered. Double-click the divider to reset it; arrow keys move it when it has focus (Shift for bigger steps).
- Below a breakpoint (about 1280 px wide), one pane fills the screen, and an icon button in the header switches to the other. Opening a file switches to the code pane.

### 8.2 Code pane

- A tab bar: the leftmost tab is the **file explorer**. The other tabs are open files, and they follow files that are renamed or moved.
- **The explorer** works like a desktop file browser:
  - Click to select, Ctrl/⌘-click to add to the selection, Shift-click for a range.
  - A right-click menu: open, new file, new folder, cut, copy, paste, duplicate, rename, delete, copy path. Examples offer "Copy to workspace".
  - Keyboard: arrows to move and expand, Enter to open, F2 to rename, Delete, and Ctrl/⌘ + C, X, V, D and A.
  - Drag to move into a folder; hold Ctrl or Alt to copy. Dragging an example copies it. Text files (`.ts`, `.js`, `.json`, `.md`, `.txt`) dragged in from the computer are added.
  - Names are edited in place. Copies that would clash get " copy", " copy 2", and so on.
- Double-clicking a file in the explorer opens it in a new tab, or switches to its tab if it's already open.
- The editor provides TypeScript language services (autocomplete, errors, hover docs) against the `roboscript` type definitions.

### 8.3 Arena pane

- Canvas rendering of the map, bots, shots, health and shield bars. The camera follows your bot by default, zoomed a little past its accurate range; scroll to zoom out as far as the whole map. It can follow any other bot or show the whole map.
- **Shots** are drawn as a bullet streak flying down the firing line at 240 tiles/s, sized in tiles so it scales with zoom, with an impact burst where it lands. The hit or miss is already decided when the gun fires, so this is only a picture of it: a hit's streak homes on the target's current position, and a miss flies a little wide and carries on until it strikes a wall or runs 40 tiles past the target. Health drops when the gun fires, slightly before a long shot's streak arrives.
- **Art direction (later):** the body-relative movement (turning, strafing, slower backward) reads as bipedal walker mechs, so that is the intended look once bots get proper art.
- **Free camera:** dragging the view breaks away from the followed bot. Scrolling then zooms around the pointer, clicking or dragging on the minimap moves the view there, and clicking a bot follows it. Dashed rings mark the followed bot's accurate range and vision range, and a minimap shows the whole map with the on-screen area outlined. The zone is drawn on both (§4.8).
- **Controls:** start, pause, single-step one tick, restart, and speed (1/8× to 8×, plus "as fast as possible").
- **Settings dialog:**
  - Map.
  - The player's bot (any detected bot in the workspace).
  - Up to 9 opponents: example bots or the player's other bots. The same bot may appear more than once.
  - Random seed.
- **Fog-of-war toggle** shows the map from the followed bot's line of sight (your bot's in whole-map and free view). It switches off once that bot is eliminated.
- **Console** in the bottom ¼: the player's bot's logs and errors, tagged with tick numbers and filterable. A dropdown to show logs from any bot in the lobby, since all of them are the player's own code locally.
- An inspector showing the followed bot's health, shield, gun cooldown, position, heading, speed, and its request after the tick (your bot's in whole-map view). It's the same component as the replay drawer later.

## 9. Tech stack

Carried over from v1 except where noted:

- **pnpm monorepo:**
  - `packages/engine`: pure simulation, rules, and constants.
  - `packages/runtime`: the `Robot` base class, helpers, and worker host. Shared by the browser and the future server. **New.**
  - `packages/client`: the web app.
  - `packages/server`: later milestones.
- **Client:** Vite, React, TypeScript.
- **Editor: Monaco** instead of v1's CodeMirror (decided). Multi-file TypeScript with type checking against a `.d.ts` comes built in.
- **Bundling:** `esbuild-wasm`. **New.**
- **Storage:** IndexedDB, through a thin wrapper such as `idb`.
- **Rendering:** Canvas 2D, as in v1.
- **Tests:** Vitest for engine rules, covering movement, collisions, visibility fractions, cover, damage, and tick ordering.
- **Later:** Hono, better-auth, Drizzle and Postgres, Fly.io (as in v1); `isolated-vm` for the bot sandbox; OpenSkill for ratings.

## 10. Milestone 1 scope

**In scope:**
- The workspace: file explorer, tabs, autosave, TypeScript and JavaScript.
- Building bots and finding them in the workspace.
- The local arena, with lobbies of up to 10 bots.
- The full rules in §4: tiles with walls and cover, continuous movement, visible fraction, the rifle, health and shield.
- The base API and helpers in §5.
- Time limits and error handling.
- The console, fog-of-war toggle, and playback controls.
- At least two maps (generated).
- At least two example bots, ideally showing different styles: a "rusher" that uses `nearestEnemy` and `goTo`, and a "cover user" that uses `visibleFraction` and memory.

**Out of scope:** accounts, the server, the ladder, matchmaking, saved replays, pickups, loadouts, more weapons, a debug draw API, and news and dashboard pages.

**Done when:** a new player can open the site, copy an example bot, edit it, run a 10-bot local match, read their bot's logs, and see a code change reflected in the next run.

---

## 11. Later milestones (vision, not yet designed)

Recorded here so nothing from the original draft is lost.

- **Match format:** 8–10 bot free-for-all, 2–5 minutes, the shrinking zone (§4.8, now built), and a ranked ladder using OpenSkill or TrueSkill.
- **Weapon categories:**
  - Short-range burst weapons that reward getting close.
  - Lock-on missiles with limited ammo and travel time, so the target can reach cover.
  - Long-range weapons with high damage and long reloads.
  - Beam weapons whose damage ramps up.
  - The M1 rifle may not survive past M1.
- **Loadouts:** configured outside matches with a point budget; they set the bot's basic strategy.
- **Pickups:** ammo, heals, and upgrades that add to the loadout and never replace it.
- **Later ideas:** deployables, firing that gives away your position, stealth, radar, x-ray detection, and hand-made maps (M1 maps are generated).
- **Server matches:** run as fast as resources allow. Replays are keyframes plus per-tick events, with the player's own bot's line of sight and logs only.
- **Replay viewer:** playback controls, a fog-of-war toggle, and a drawer with logs, health and shield, and pickups.
- **Offline play:**
  - One active ladder bot per player, frozen as a copy when submitted.
  - Up to 6 banked matches, then 1 more per hour.
  - **[Open]** Does being pulled into another player's match as a filler use up the filler's allowance or change their rating?
- **Debug draw API:** lines and text on the map, saved in the owner's replays.
- **Anti-collusion:** bots get anonymous per-match IDs and never see player names.
- **Dashboard:** news, recent replays, a queue button, the ladder, and a link to the dev screen.

## 12. Decisions and open questions

**Decided (2026-12-07):**
- Hits use seeded random rolls against `p = 2v / (1+v)`, for now.
- Vision range is capped at 96 tiles (prototype scale).
- Enemy health and shield are hidden (revisit later).
- A CPU bucket instead of a hard per-tick limit.
- Monaco for the editor.
- Ticks at 15 per second.
- Bots keep facing and turning, with helpers handling them by default.
- `Robot` is an abstract class; `onTick` and every event handler are optional overrides.
- No built-in enemy memory; `this.enemies` holds this tick's snapshots only.
- Event handlers may issue actions.
- Shield-break cues go to everyone who can see the target.
- The request is a set of standing orders, relative to the body: signed `ahead`, `strafe` and `turn` amounts, a `speed` cap, and a `fire` target. Writing replaces, impossible actions are ignored, and `fire` clears itself when the target leaves view.
- `goTo` uses only `turn` and `ahead`, turning first.
- Weapons have a firing arc; the M1 rifle's is ±45°, matching the front-armor cone.

**Decided (2026-12-10):**
- The movement and armor model in §4.3 and the cover rules in §4.5 stand for M1. Both get retuned as weapons and pickups arrive.
- The body heading, geometric cover, and the console's any-bot dropdown are accepted.

**Open:** none for M1.

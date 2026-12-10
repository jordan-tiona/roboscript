import {
  Robot, RIFLE, TICKS_PER_SECOND,
  type BotId, type Circle, type Enemy, type EnemyShieldBrokenEvent, type HitByEvent, type ShotHitEvent, type Vec2,
} from "roboscript";

const FULL_HP = 130; // health + shield; assume enemies start full
const PREFERRED_RANGE = 22; // inside RIFLE.accurateRange, with room to back off
const MEMORY_TICKS = 90; // forget enemies not seen for 6 s
const GOOD_COVER = 0.25; // a spot counts as cover if at most a quarter of us shows from the threat
const REPICK_TICKS = 15; // re-check cover at most once a second
const MAX_RETREAT_TICKS = 90; // still being hit after 6 s of running: running isn't working
const STAND_TICKS = 75; // after deciding to stand and fight, don't run again for 5 s

/**
 * Sentinel: a more careful bot that shows off the deeper parts of the API.
 *  - Remembers enemies after they leave view (snapshots are frozen, so storing one is remembering it).
 *  - Estimates enemy health from its own hits and shield-break cues, and focuses the weakest.
 *  - Strafes while keeping its front armor toward the target.
 *  - Retreats to the best nearby cover when its shield breaks, and waits there for it to regenerate.
 *    If the cover stops working (the attacker moved, or there's none nearby), it turns and fights.
 *  - Moves into the zone early, and doesn't chase or hide outside it.
 */
export default class Sentinel extends Robot {
  private memory = new Map<BotId, Enemy>();
  private estHp = new Map<BotId, number>();
  private targetId: BotId | null = null;
  private strafeDir = 1;

  // Retreat state.
  private retreating = false;
  private cover: Vec2 | null = null; // where we're hiding
  private threat: Vec2 | null = null; // where the last shot came from
  private retreatStart = 0;
  private lastHit = -Infinity;
  private lastCoverPick = -Infinity;
  private standUntil = 0; // tick before which we fight instead of running
  private refuge: Vec2 | null = null; // where we're headed to get inside the zone

  // ── Events ────────────────────────────────────────────────────────────────

  override onEnemySpotted(e: Enemy): void {
    if (!this.estHp.has(e.id)) this.estHp.set(e.id, FULL_HP);
  }

  override onShotHit(e: ShotHitEvent): void {
    this.estHp.set(e.target.id, (this.estHp.get(e.target.id) ?? FULL_HP) - e.damage);
  }

  override onEnemyShieldBroken(e: EnemyShieldBrokenEvent): void {
    // Shield is gone, so at most 100 health remains, maybe less.
    this.estHp.set(e.enemy.id, Math.min(this.estHp.get(e.enemy.id) ?? FULL_HP, 100));
    // Someone else is softening this bot up nearby: a good moment to join in.
    if (!e.byYou && e.enemy.distance < RIFLE.halfAccuracyRange) this.targetId = e.enemy.id;
  }

  override onEnemyDestroyed(e: { enemy: Enemy }): void {
    this.memory.delete(e.enemy.id);
    this.estHp.delete(e.enemy.id);
    if (this.targetId === e.enemy.id) this.targetId = null;
  }

  override onHitBy(e: HitByEvent): void {
    this.lastHit = this.tick;
    this.threat = e.from;
    if (this.shield > 0 || this.tick < this.standUntil) return;

    if (!this.retreating) {
      this.takeCover(`shield down (health ${this.health.toFixed(0)})`);
    } else if (this.tick - this.lastCoverPick >= REPICK_TICKS && this.cover && this.visibleFraction(e.from, this.cover) > GOOD_COVER) {
      // The shooter can see our hiding spot (it moved, or it's someone else): find another.
      this.takeCover("cover is exposed");
    }
  }

  override onShieldRestored(): void {
    if (!this.retreating) return;
    this.log("shield restored, back to work");
    this.endRetreat(0);
  }

  override onCollision(): void {
    this.strafeDir = -this.strafeDir;
  }

  // ── Every tick ────────────────────────────────────────────────────────────

  override onTick(): void {
    for (const e of this.enemies) this.memory.set(e.id, e);
    for (const [id, e] of this.memory) if (this.tick - e.tick > MEMORY_TICKS) this.memory.delete(id);

    if (this.moveIntoZone()) return;
    if (this.retreating && this.holdCover()) return;

    const target = this.pickTarget();
    if (target) {
      this.engage(target);
      return;
    }

    // Nothing visible: hunt the most recently seen enemy, or patrol to random spots.
    const lastSeen = [...this.memory.values()]
      .filter((e) => this.inZone(e))
      .sort((a, b) => b.tick - a.tick)[0];
    if (lastSeen) this.goTo(lastSeen.position);
    else if (!this.navigating) this.goTo(this.randomSpot(this.zone.next));
  }

  /**
   * Head into the zone once it's about to matter: outside the safe circle, or outside the
   * next one with less than 20 s to go. Fights on the way only with what's in front.
   * Returns true while it's in charge.
   */
  private moveIntoZone(): boolean {
    const zone = this.zone;
    const soon = zone.phase === "shrinking" || zone.ticksLeft < 20 * TICKS_PER_SECOND;
    if (this.inZone() && !(soon && !this.inZone(this.position, zone.next))) {
      this.refuge = null;
      return false;
    }
    if (!this.refuge || !this.navigating || !this.inZone(this.refuge, zone.next)) {
      this.refuge = this.randomSpot(zone.next);
      this.log(`moving into the zone, to (${this.refuge.x.toFixed(0)}, ${this.refuge.y.toFixed(0)})`);
      if (this.retreating) this.endRetreat(0);
    }
    this.goTo(this.refuge);
    const enemy = this.pickTarget();
    if (enemy && this.inArc(enemy) && this.hitChance(enemy) >= 0.3) this.fire(enemy);
    else this.holdFire();
    return true;
  }

  private pickTarget(): Enemy | undefined {
    const current = this.targetId !== null ? this.enemy(this.targetId) : undefined;
    if (current) return current;
    // Weakest by our estimate, then nearest.
    const best = [...this.enemies].sort(
      (a, b) => (this.estHp.get(a.id) ?? FULL_HP) - (this.estHp.get(b.id) ?? FULL_HP) || a.distance - b.distance,
    )[0];
    this.targetId = best?.id ?? null;
    return best;
  }

  private engage(target: Enemy): void {
    this.faceToward(target); // front armor and firing arc toward the target
    // Don't spend the cooldown on long shots while closing in: accuracy falls off past RIFLE.accurateRange.
    if (this.hitChance(target) >= 0.3) this.fire(target);
    else this.holdFire();
    // Hold a preferred range and strafe, switching direction every 1.5 s.
    if (this.tick % 22 === 0) this.strafeDir = -this.strafeDir;
    this.request.ahead = Math.max(-1, Math.min(1, target.distance - PREFERRED_RANGE));
    this.request.strafe = this.strafeDir;
  }

  // ── Retreating ────────────────────────────────────────────────────────────

  /** Head for cover from the last shot, or stand and fight if there's none nearby. */
  private takeCover(reason: string): void {
    this.lastCoverPick = this.tick;
    const spot = this.threat && this.findCover(this.threat);
    if (!spot) {
      this.log(`${reason}, no cover nearby: fighting`);
      this.endRetreat(STAND_TICKS);
      return;
    }
    if (!this.retreating) this.retreatStart = this.tick;
    this.retreating = true;
    this.cover = spot;
    this.log(`${reason}, taking cover at (${spot.x.toFixed(0)}, ${spot.y.toFixed(0)})`);
    this.goTo(spot);
  }

  /** One tick of retreating. Returns false once the retreat is over and we should fight. */
  private holdCover(): boolean {
    const enemy = this.nearestEnemy();
    const beingHit = this.tick - this.lastHit < REPICK_TICKS;

    // Running for a while and still getting shot: we can't get away, so make a stand.
    if (beingHit && this.tick - this.retreatStart > MAX_RETREAT_TICKS) {
      this.log("can't shake them: fighting");
      this.endRetreat(STAND_TICKS);
      return false;
    }

    if (this.navigating) {
      // Still on the way. goTo is driving, so we can only shoot what's in front of us.
      if (enemy && this.inArc(enemy)) this.fire(enemy);
      return true;
    }

    // In cover. Shot at with the shooter in view means the cover isn't working: fight back.
    if (beingHit && enemy) {
      this.log("cover isn't working: fighting");
      this.endRetreat(STAND_TICKS);
      return false;
    }
    // Front armor toward the danger, and only take good shots so we don't give ourselves away.
    const watch = enemy?.position ?? this.threat;
    if (watch) this.faceToward(watch);
    if (enemy && this.hitChance(enemy) >= 0.5) this.fire(enemy);
    else this.holdFire();
    return true;
  }

  private endRetreat(standTicks: number): void {
    this.retreating = false;
    this.cover = null;
    this.standUntil = this.tick + standTicks;
    if (this.navigating) this.stop();
  }

  /**
   * The walkable tile within reach that is least visible from the threat, or null if none
   * nearby hides us well (GOOD_COVER) and it's better to stand and fight.
   */
  private findCover(threat: Vec2): Vec2 | null {
    let best: Vec2 | null = null;
    let bestScore = Infinity;
    const cx = Math.floor(this.x);
    const cy = Math.floor(this.y);
    for (let y = cy - 10; y <= cy + 10; y++) {
      for (let x = cx - 10; x <= cx + 10; x++) {
        if (!this.map.isWalkable(x, y)) continue;
        const spot = { x: x + 0.5, y: y + 0.5 };
        if (!this.inZone(spot)) continue;
        const exposure = this.visibleFraction(threat, spot);
        if (exposure > GOOD_COVER) continue;
        const score = exposure * 10 + Math.hypot(spot.x - this.x, spot.y - this.y) * 0.3;
        if (score < bestScore) {
          bestScore = score;
          best = spot;
        }
      }
    }
    return best;
  }

  /** A random walkable spot inside a circle. */
  private randomSpot(circle: Circle): Vec2 {
    for (let i = 0; i < 100; i++) {
      const angle = this.random() * 2 * Math.PI;
      const r = circle.radius * Math.sqrt(this.random());
      const x = Math.floor(circle.center.x + Math.cos(angle) * r);
      const y = Math.floor(circle.center.y + Math.sin(angle) * r);
      if (this.map.isWalkable(x, y)) return { x: x + 0.5, y: y + 0.5 };
    }
    return circle.center;
  }
}

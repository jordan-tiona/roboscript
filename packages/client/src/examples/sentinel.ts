import {
  Robot, RIFLE,
  type BotId, type Enemy, type EnemyShieldBrokenEvent, type HitByEvent, type ShotHitEvent, type Vec2,
} from "roboscript";

const FULL_HP = 130; // health + shield; assume enemies start full
const PREFERRED_RANGE = 9;
const MEMORY_TICKS = 90; // forget enemies not seen for 6 s

/**
 * Sentinel: a more careful bot that shows off the deeper parts of the API.
 *  - Remembers enemies after they leave view (snapshots are frozen, so storing one is remembering it).
 *  - Estimates enemy health from its own hits and shield-break cues, and focuses the weakest.
 *  - Strafes while keeping its front armor toward the target.
 *  - Retreats to the best nearby cover when its shield breaks, and waits for it to regenerate.
 */
export default class Sentinel extends Robot {
  private memory = new Map<BotId, Enemy>();
  private estHp = new Map<BotId, number>();
  private targetId: BotId | null = null;
  private retreating = false;
  private strafeDir = 1;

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
    if (this.shield === 0 && !this.retreating) {
      this.retreating = true;
      this.log(`shield down (health ${this.health.toFixed(0)}), retreating`);
      this.goTo(this.findCover(e.from));
    }
  }

  override onShieldRestored(): void {
    this.retreating = false;
    this.log("shield restored, back to work");
  }

  override onCollision(): void {
    this.strafeDir = -this.strafeDir;
  }

  // ── Every tick ────────────────────────────────────────────────────────────

  override onTick(): void {
    for (const e of this.enemies) this.memory.set(e.id, e);
    for (const [id, e] of this.memory) if (this.tick - e.tick > MEMORY_TICKS) this.memory.delete(id);

    if (this.retreating) {
      // Fire back if something is in view, but let goTo keep driving.
      const threat = this.nearestEnemy();
      if (threat) this.fire(threat);
      return;
    }

    const target = this.pickTarget();
    if (target) {
      this.engage(target);
      return;
    }

    // Nothing visible: hunt the most recently seen enemy, or patrol toward the center.
    const lastSeen = [...this.memory.values()].sort((a, b) => b.tick - a.tick)[0];
    if (lastSeen) this.goTo(lastSeen.position);
    else if (!this.navigating) this.goTo(this.map.center);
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
    // Don't spend the cooldown on long shots while closing in: accuracy falls off past 10 tiles.
    if (this.hitChance(target) >= 0.3) this.fire(target);
    else this.holdFire();
    // Hold a preferred range and strafe, switching direction every 1.5 s.
    if (this.tick % 22 === 0) this.strafeDir = -this.strafeDir;
    this.request.ahead = Math.max(-1, Math.min(1, target.distance - PREFERRED_RANGE));
    this.request.strafe = this.strafeDir;
  }

  /** The walkable tile within reach that is least visible from the threat. */
  private findCover(threat: Vec2): Vec2 {
    let best: Vec2 = this.position;
    let bestScore = Infinity;
    const cx = Math.floor(this.x);
    const cy = Math.floor(this.y);
    for (let y = cy - 7; y <= cy + 7; y++) {
      for (let x = cx - 7; x <= cx + 7; x++) {
        if (!this.map.isWalkable(x, y)) continue;
        const spot = { x: x + 0.5, y: y + 0.5 };
        const exposure = this.visibleFraction(threat, spot);
        const score = exposure * 10 + Math.hypot(spot.x - this.x, spot.y - this.y) * 0.3;
        if (score < bestScore) {
          bestScore = score;
          best = spot;
        }
      }
    }
    return best;
  }
}

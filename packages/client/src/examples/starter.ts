import {
  Robot, RIFLE, TICKS_PER_SECOND,
  type Circle, type Enemy, type HitByEvent, type ShotHitEvent, type Vec2, type Zone,
} from "roboscript";

/**
 * Your first bot. Any file whose default export is a class extending Robot
 * can be picked in the arena settings.
 *
 * Every method below is optional: override only what you need.
 *
 * What it does, in order of priority:
 *  1. The zone is closing in: get inside it, shooting whatever's in front on the way.
 *  2. Enemy in view: shoot at it, drive into accurate range, then stop and face it.
 *  3. No enemy in view: go check where one was last seen (or where a shot came from).
 *  4. Nothing to go on: explore, one random spot inside the zone after another.
 */
export default class MyBot extends Robot {
  /** Where an enemy was last seen, or a shot came from. Cleared once we've looked. */
  private lead: Vec2 | null = null;
  /** Where we're headed to get inside the zone. */
  private refuge: Vec2 | null = null;

  override onStart(): void {
    this.log(`Bot ${this.id} ready at (${this.x.toFixed(1)}, ${this.y.toFixed(1)})`);
  }

  // Called when an enemy comes into view.
  override onEnemySpotted(enemy: Enemy): void {
    this.log(`spotted bot ${enemy.id}, ${enemy.distance.toFixed(0)} tiles away`);
  }

  // Called when a zone stage starts: zone.next is where the safe circle is heading.
  override onZoneAnnounced(zone: Zone): void {
    this.log(`zone ${zone.stage}: starts shrinking to radius ${zone.next.radius.toFixed(0)} in ${(zone.ticksLeft / TICKS_PER_SECOND).toFixed(0)} s`);
  }

  // Called when you take a hit.
  override onHitBy(e: HitByEvent): void {
    this.log(`hit for ${e.damage.toFixed(1)} by bot ${e.attackerId}`);
    // Shot by someone we can't see: go and find them.
    if (this.enemies.length === 0) this.lead = e.from;
  }

  // Called when one of your shots lands.
  override onShotHit(e: ShotHitEvent): void {
    this.log(`hit bot ${e.target.id} for ${e.damage.toFixed(1)}`);
  }

  // Called every tick, after the event handlers.
  override onTick(): void {
    const target = this.nearestEnemy();

    if (this.zoneClosingIn()) {
      this.lead = null;
      if (!this.refuge || !this.navigating || !this.inZone(this.refuge, this.zone.next)) this.refuge = this.randomSpot(this.zone.next);
      this.goTo(this.refuge);
      if (target && this.inArc(target)) this.fire(target);
      return;
    }
    this.refuge = null;

    if (target) {
      this.lead = target.position; // remember it, in case it slips out of view
      this.fire(target); // standing order: fire whenever the gun is ready, until it leaves view
      // Accuracy falls off past RIFLE.accurateRange, so close in before stopping to shoot,
      // unless that would mean leaving the zone.
      if (target.distance > RIFLE.accurateRange - 5 && this.inZone(target)) this.goTo(target);
      else this.faceToward(target); // in range: stand and keep the front armor (and the gun) on it
      return;
    }

    if (this.lead) {
      this.goTo(this.lead);
      if (!this.navigating) this.lead = null; // arrived and nobody's here: back to exploring
      return;
    }

    if (!this.navigating) this.goTo(this.randomSpot(this.zone.next));
  }

  /** Outside the safe circle, or outside the next one with the zone about to close on us. */
  private zoneClosingIn(): boolean {
    const zone = this.zone;
    if (!this.inZone()) return true;
    const soon = zone.phase === "shrinking" || zone.ticksLeft < 15 * TICKS_PER_SECOND; // 15 s
    return soon && !this.inZone(this.position, zone.next);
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

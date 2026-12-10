import { Robot, RIFLE, TICKS_PER_SECOND, type Circle, type HitByEvent, type Vec2 } from "roboscript";

/**
 * Rusher: charges the nearest enemy it can see and shoots until one of them drops.
 * Uses only the built-in helpers: nearestEnemy, goTo, faceToward, inZone, and the fire standing order.
 */
export default class Rusher extends Robot {
  /** Where we're headed to get inside the zone. */
  private refuge: Vec2 | null = null;

  override onTick(): void {
    const target = this.nearestEnemy();
    // Save the gun for full-accuracy shots: past RIFLE.accurateRange, accuracy drops fast.
    if (target && target.distance <= RIFLE.accurateRange) this.fire(target); // keeps firing until it leaves view
    else this.holdFire();

    // The zone comes first: get inside before it closes in.
    const zone = this.zone;
    const soon = zone.phase === "shrinking" || zone.ticksLeft < 15 * TICKS_PER_SECOND;
    if (!this.inZone() || (soon && !this.inZone(this.position, zone.next))) {
      if (!this.refuge || !this.navigating || !this.inZone(this.refuge, zone.next)) this.refuge = this.randomSpot(zone.next);
      this.goTo(this.refuge);
      return;
    }
    this.refuge = null;

    if (target) {
      // Close in, well inside accurate range, as long as that doesn't mean leaving the zone.
      if (target.distance > 20 && this.inZone(target)) this.goTo(target);
      else this.faceToward(target); // close enough: keep the front armor (and the gun) on it
      return;
    }
    if (!this.navigating) this.goTo(this.randomSpot(zone.next));
  }

  // Shot by someone we can't see: turn toward where the shot came from.
  override onHitBy(e: HitByEvent): void {
    if (this.enemies.length === 0) this.faceToward(e.from);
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

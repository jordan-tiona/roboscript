import { Robot, type HitByEvent, type Vec2 } from "roboscript";

/**
 * Rusher: charges the nearest enemy it can see and shoots until one of them drops.
 * Uses only the built-in helpers: nearestEnemy, goTo, faceToward, and the fire standing order.
 */
export default class Rusher extends Robot {
  override onTick(): void {
    const target = this.nearestEnemy();
    if (target) {
      this.fire(target); // keeps firing whenever possible until the target leaves view
      if (target.distance > 6) this.goTo(target); // close in
      else this.faceToward(target); // in range: keep the front armor (and the gun) on it
      return;
    }
    if (!this.navigating) this.goTo(this.randomFloorTile());
  }

  // Shot by someone we can't see: turn toward where the shot came from.
  override onHitBy(e: HitByEvent): void {
    if (this.enemies.length === 0) this.faceToward(e.from);
  }

  private randomFloorTile(): Vec2 {
    for (;;) {
      const x = Math.floor(this.random() * this.map.width);
      const y = Math.floor(this.random() * this.map.height);
      if (this.map.isWalkable(x, y)) return { x: x + 0.5, y: y + 0.5 };
    }
  }
}

import { Robot, type Enemy, type HitByEvent, type ShotHitEvent } from "roboscript";

/**
 * Your first bot. Any file whose default export is a class extending Robot
 * can be picked in the arena settings.
 *
 * Every method below is optional: override only what you need.
 */
export default class MyBot extends Robot {
  override onStart(): void {
    this.log(`Bot ${this.id} ready at (${this.x.toFixed(1)}, ${this.y.toFixed(1)})`);
  }

  // Called when an enemy comes into view.
  override onEnemySpotted(enemy: Enemy): void {
    this.fire(enemy); // standing order: keep firing whenever possible until it leaves view
  }

  // Called when you take a hit.
  override onHitBy(e: HitByEvent): void {
    this.log(`hit for ${e.damage.toFixed(1)} by bot ${e.attackerId}`);
  }

  // Called when one of your shots lands.
  override onShotHit(e: ShotHitEvent): void {
    this.log(`hit bot ${e.target.id} for ${e.damage.toFixed(1)}`);
  }

  // Called every tick, after the event handlers.
  override onTick(): void {
    const target = this.nearestEnemy();
    if (target) this.faceToward(target);
    else if (!this.navigating) this.goTo(this.map.center);
  }
}

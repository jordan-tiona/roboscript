import { Robot, RIFLE, type Enemy, type HitByEvent, type ShotHitEvent, type Vec2 } from "roboscript";

/**
 * Your first bot. Any file whose default export is a class extending Robot
 * can be picked in the arena settings.
 *
 * Every method below is optional: override only what you need.
 *
 * What it does, in order of priority:
 *  1. Enemy in view: shoot at it, drive into accurate range, then stop and face it.
 *  2. No enemy in view: go check where one was last seen (or where a shot came from).
 *  3. Nothing to go on: explore, one random spot after another.
 */
export default class MyBot extends Robot {
  /** Where an enemy was last seen, or a shot came from. Cleared once we've looked. */
  private lead: Vec2 | null = null;

  override onStart(): void {
    this.log(`Bot ${this.id} ready at (${this.x.toFixed(1)}, ${this.y.toFixed(1)})`);
  }

  // Called when an enemy comes into view.
  override onEnemySpotted(enemy: Enemy): void {
    this.log(`spotted bot ${enemy.id}, ${enemy.distance.toFixed(0)} tiles away`);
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
    if (target) {
      this.lead = target.position; // remember it, in case it slips out of view
      this.fire(target); // standing order: fire whenever the gun is ready, until it leaves view
      // Accuracy falls off past RIFLE.accurateRange, so close in before stopping to shoot.
      if (target.distance > RIFLE.accurateRange - 5) this.goTo(target);
      else this.faceToward(target); // in range: stand and keep the front armor (and the gun) on it
      return;
    }

    if (this.lead) {
      this.goTo(this.lead);
      if (!this.navigating) this.lead = null; // arrived and nobody's here: back to exploring
      return;
    }

    if (!this.navigating) this.goTo(this.randomFloorTile());
  }

  private randomFloorTile(): Vec2 {
    for (;;) {
      const x = Math.floor(this.random() * this.map.width);
      const y = Math.floor(this.random() * this.map.height);
      if (this.map.isWalkable(x, y)) return { x: x + 0.5, y: y + 0.5 };
    }
  }
}

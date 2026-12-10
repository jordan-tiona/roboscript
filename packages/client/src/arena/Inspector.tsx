import { insideCircle, MAX_HEALTH, MAX_SHIELD, RIFLE, TICKS_PER_SECOND, type BotFrame, type ZoneState } from "@roboscript/engine";
import type { BotInfo } from "./match";

interface Props {
  info: BotInfo;
  bot: BotFrame;
  /** How many enemies the bot sees this tick. */
  sees: number;
  bots: readonly BotInfo[];
  zone: ZoneState;
}

const deg = (rad: number) => `${((rad * 180) / Math.PI).toFixed(0)}°`;
const tiles = (n: number) => (n === Infinity ? "∞" : n === -Infinity ? "-∞" : n.toFixed(1));

/** Live state of one bot: health, shield, gun, motion, and its standing orders. */
export function Inspector({ info, bot, sees, bots, zone }: Props) {
  const { request: r } = bot;
  const reload = bot.gunCooldown / RIFLE.cooldown;
  const fireTarget = r.fire === null ? "—" : (bots[r.fire]?.name ?? `#${r.fire}`);
  return (
    <div className="inspector">
      <div className="inspector-name" style={{ color: info.color }}>{info.name}</div>

      <div className="bar"><span style={{ width: `${(bot.health / MAX_HEALTH) * 100}%` }} className="bar-health" /></div>
      <div className="inspector-row">Health {bot.health.toFixed(0)} / {MAX_HEALTH}</div>
      <div className="bar"><span style={{ width: `${(bot.shield / MAX_SHIELD) * 100}%` }} className="bar-shield" /></div>
      <div className="inspector-row">Shield {bot.shield.toFixed(0)} / {MAX_SHIELD}</div>
      <div className="bar"><span style={{ width: `${(1 - reload) * 100}%` }} className={bot.gunCooldown === 0 ? "bar-gun-ready" : "bar-gun"} /></div>
      <div className="inspector-row">
        Gun {bot.gunCooldown === 0 ? "ready" : `reloading, ${(bot.gunCooldown / TICKS_PER_SECOND).toFixed(1)} s`}
      </div>

      {bot.alive && !insideCircle(zone, bot) && (
        <div className="inspector-row inspector-warning">Outside the zone: −{zone.damagePerSecond} health/s</div>
      )}

      <div className="inspector-row muted">
        ({bot.x.toFixed(1)}, {bot.y.toFixed(1)}) · {deg(bot.heading)} · {bot.speed.toFixed(1)} tiles/s · sees {sees}
      </div>

      <div className="inspector-heading" title="this.request: the bot's standing orders, after this tick's movement">Request</div>
      <table className="inspector-request">
        <tbody>
          <tr><td>ahead</td><td>{tiles(r.ahead)}</td><td>strafe</td><td>{tiles(r.strafe)}</td></tr>
          <tr><td>turn</td><td>{deg(r.turn)}</td><td>speed</td><td>{r.speed === Infinity ? "max" : r.speed.toFixed(1)}</td></tr>
          <tr><td>fire</td><td colSpan={3}>{fireTarget}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

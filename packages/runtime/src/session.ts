import type { MatchInfo, Observation } from "@roboscript/engine";
import * as api from "./api.js";
import { attach, botRandom, Robot, runEnd, runStart, runTick, writeLog, type LogLevel, type LogLine, type MatchEnd } from "./robot.js";
import type { HostMessage, WorkerMessage } from "./protocol.js";

const now = (): number => (typeof performance !== "undefined" ? performance.now() : Date.now());

/**
 * The file name bot code runs under, so stack frames from it can be told apart and mapped
 * back to the player's source with the bundle's source map. Line numbers in those frames
 * are the bundle's own: the wrapper below adds no lines before the code.
 */
export const BOT_SOURCE_URL = "roboscript-bot.js";

/**
 * Turn a bundled bot script into a bot instance. The bundle is an IIFE that assigns its
 * module exports to `__bot`, with `import … from "roboscript"` bound to `__roboscript`.
 */
export function instantiateBot(code: string): Robot {
  // Indirect eval runs in the global scope, like new Function, but without the lines that
  // new Function adds before the body, which would shift every line number.
  const source =
    `(function (__roboscript) {${code}\n;return typeof __bot === "undefined" ? undefined : __bot;\n})` +
    `\n//# sourceURL=${BOT_SOURCE_URL}`;
  const factory = (0, eval)(source) as (roboscript: typeof api) => { default?: unknown } | undefined;
  const mod = factory(api);
  const Cls = mod?.default;
  if (typeof Cls !== "function" || !(Cls.prototype instanceof Robot)) {
    throw new Error("The bot's default export must be a class that extends Robot");
  }
  return new (Cls as new () => Robot)();
}

/** Runs one bot. Used inside a Web Worker, or in-process for tests. */
export class BotSession {
  private bot: Robot | null = null;

  /** Route console output and Math.random from bot code to the current bot. */
  log(level: LogLevel, args: unknown[]): void {
    if (this.bot) writeLog(this.bot, level, args);
  }

  random(): number {
    return this.bot ? botRandom(this.bot) : 0;
  }

  handle(msg: HostMessage): WorkerMessage {
    switch (msg.type) {
      case "init":
        return this.init(msg.code, msg.info, msg.obs);
      case "tick": {
        if (!this.bot) throw new Error("tick before init");
        const start = now();
        const out = runTick(this.bot, msg.obs, msg.bucket);
        return { type: "result", tick: msg.obs.tick, request: out.request, cpu: now() - start, logs: out.logs };
      }
      case "end":
        return { type: "ended", logs: this.bot ? runEnd(this.bot, msg.result) : [] };
    }
  }

  private init(code: string, info: MatchInfo, obs: Observation): WorkerMessage {
    const start = now();
    try {
      this.bot = instantiateBot(code);
    } catch (err) {
      return { type: "ready", ok: false, error: err instanceof Error ? (err.stack ?? err.message) : String(err), logs: [] };
    }
    attach(this.bot, info, obs);
    const logs: LogLine[] = runStart(this.bot);
    return { type: "ready", ok: true, cpu: now() - start, logs };
  }
}

export type { MatchEnd };

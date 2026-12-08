import type { BotId, MatchInfo, MatchResult, Observation, Simulation, TickOutput } from "@roboscript/engine";
import type { HostMessage, WorkerMessage } from "./protocol.js";
import type { LogLevel, LogLine, MatchEnd } from "./robot.js";
import { BotSession } from "./session.js";

// CPU bucket (design §5.6).
export const CPU_PER_TICK_MS = 10;
export const CPU_BUCKET_MAX_MS = 500;
export const START_BUDGET_MS = 1000;
/** Wall-clock time a tick may take before the bot's worker is terminated. */
export const TICK_KILL_MS = 2000;
const START_KILL_MS = 3000;

type Ready = Extract<WorkerMessage, { type: "ready" }>;
type Result = Extract<WorkerMessage, { type: "result" }>;

/** A running bot, wherever it lives (Web Worker, or in-process for tests). */
export interface BotConnection {
  send(msg: HostMessage): Promise<WorkerMessage>;
  terminate(): void;
}

/** Runs a bot in the current thread. For tests and tools; no isolation, no kill switch. */
export class InProcessConnection implements BotConnection {
  private readonly session = new BotSession();
  async send(msg: HostMessage): Promise<WorkerMessage> {
    return this.session.handle(msg);
  }
  terminate(): void {}
}

/** The parts of a Web Worker this file uses. */
export interface WorkerLike {
  postMessage(msg: unknown): void;
  terminate(): void;
  addEventListener(type: "message", listener: (e: { data: unknown }) => void): void;
  addEventListener(type: "error", listener: (e: { message?: string; preventDefault(): void }) => void): void;
}

/** Runs a bot in a Web Worker created by `create`. */
export class WorkerConnection implements BotConnection {
  private readonly worker: WorkerLike;
  private pending: ((msg: WorkerMessage) => void) | null = null;
  private failed: ((err: Error) => void) | null = null;

  constructor(create: () => WorkerLike) {
    this.worker = create();
    this.worker.addEventListener("message", (e) => {
      const resolve = this.pending;
      this.pending = null;
      this.failed = null;
      resolve?.(e.data as WorkerMessage);
    });
    this.worker.addEventListener("error", (e) => {
      e.preventDefault();
      const reject = this.failed;
      this.pending = null;
      this.failed = null;
      reject?.(new Error(e.message || "worker error"));
    });
  }

  send(msg: HostMessage): Promise<WorkerMessage> {
    return new Promise((resolve, reject) => {
      this.pending = resolve;
      this.failed = reject;
      this.worker.postMessage(msg);
    });
  }

  terminate(): void {
    this.worker.terminate();
  }
}

export interface MatchLogLine {
  readonly tick: number;
  readonly botId: BotId;
  /** `note` = engine debug notes, `system` = runtime messages about the bot. */
  readonly level: LogLevel | "note" | "system";
  readonly text: string;
}

export interface MatchRunnerOptions {
  readonly onLog?: (line: MatchLogLine) => void;
}

const TIMEOUT = Symbol("timeout");
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(TIMEOUT), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}

/** Drives a Simulation with one connection per bot, enforcing the CPU bucket. */
export class MatchRunner {
  private readonly buckets: number[];
  private readonly live: boolean[];

  constructor(
    readonly sim: Simulation,
    private readonly conns: readonly BotConnection[],
    private readonly options: MatchRunnerOptions = {},
  ) {
    if (conns.length !== sim.botCount) throw new Error("One connection per bot is required");
    this.buckets = conns.map(() => CPU_BUCKET_MAX_MS);
    this.live = conns.map(() => true);
  }

  /** Load every bot and run onStart. Bots that fail are disqualified. */
  async start(codes: readonly string[]): Promise<void> {
    await Promise.all(
      this.conns.map(async (conn, id) => {
        const info: MatchInfo = this.sim.matchInfo(id);
        const reply = await this.call(id, { type: "init", code: codes[id]!, info, obs: this.sim.observe(id) }, START_KILL_MS);
        if (!reply) return;
        const ready = reply as Ready;
        this.emitLogs(id, ready.logs);
        if (!ready.ok) return this.disqualify(id, `failed to start: ${ready.error}`);
        if (ready.cpu > START_BUDGET_MS) {
          this.disqualify(id, `onStart took ${ready.cpu.toFixed(0)} ms (limit ${START_BUDGET_MS} ms)`);
        }
      }),
    );
  }

  /** Run one tick: collect every live bot's request, then step the simulation. */
  async step(): Promise<TickOutput> {
    const tick = this.sim.tick;
    const requests = new Map<BotId, Observation["request"] | null>();
    await Promise.all(
      this.conns.map(async (_conn, id) => {
        if (!this.live[id] || !this.sim.isAlive(id)) return;
        const bucket = (this.buckets[id] = Math.min(CPU_BUCKET_MAX_MS, this.buckets[id]! + CPU_PER_TICK_MS));
        const reply = await this.call(id, { type: "tick", obs: this.sim.observe(id), bucket }, TICK_KILL_MS);
        if (!reply) return;
        const result = reply as Result;
        this.emitLogs(id, result.logs);
        if (result.cpu > bucket) {
          this.buckets[id] = 0;
          requests.set(id, null);
          this.log(id, "system", `CPU overrun: tick used ${result.cpu.toFixed(1)} ms with ${bucket.toFixed(1)} ms in the bucket; this tick's changes were discarded`);
        } else {
          this.buckets[id] = bucket - result.cpu;
          requests.set(id, result.request);
        }
      }),
    );
    const out = this.sim.step(requests);
    for (const [id, notes] of out.notes) for (const text of notes) this.log(id, "note", text, tick);
    return out;
  }

  /** CPU left in each bot's bucket, in ms. */
  bucket(id: BotId): number {
    return this.buckets[id] ?? 0;
  }

  /** Send onEnd to every bot still connected, then shut them down. */
  async finish(): Promise<MatchResult> {
    const result = this.sim.result();
    await Promise.all(
      this.conns.map(async (_conn, id) => {
        if (!this.live[id]) return;
        const p = result.placements.find((pl) => pl.id === id)!;
        const end: MatchEnd = { place: p.place, kills: p.kills, ticksSurvived: p.eliminatedTick ?? result.ticks };
        const reply = await this.call(id, { type: "end", result: end }, TICK_KILL_MS);
        if (reply) this.emitLogs(id, reply.logs);
      }),
    );
    this.dispose();
    return result;
  }

  dispose(): void {
    this.conns.forEach((c, id) => {
      if (this.live[id]) c.terminate();
      this.live[id] = false;
    });
  }

  private async call(id: BotId, msg: HostMessage, killMs: number): Promise<WorkerMessage | null> {
    try {
      const reply = await withTimeout(this.conns[id]!.send(msg), killMs);
      if (reply === TIMEOUT) {
        this.disqualify(id, `no reply within ${killMs} ms; worker terminated`);
        return null;
      }
      return reply;
    } catch (err) {
      this.disqualify(id, `worker crashed: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  private disqualify(id: BotId, reason: string): void {
    this.log(id, "system", `Eliminated: ${reason}`);
    this.sim.disqualify(id);
    if (this.live[id]) this.conns[id]!.terminate();
    this.live[id] = false;
  }

  private emitLogs(id: BotId, logs: readonly LogLine[]): void {
    for (const l of logs) this.log(id, l.level, l.text);
  }

  private log(botId: BotId, level: MatchLogLine["level"], text: string, tick = this.sim.tick): void {
    this.options.onLog?.({ tick, botId, level, text });
  }
}

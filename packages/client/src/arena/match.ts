import { GameMap, Simulation, TICKS_PER_SECOND, type BotId, type Frame, type MatchResult } from "@roboscript/engine";
import { MatchRunner, WorkerConnection, type MatchLogLine } from "@roboscript/runtime";
import { bundleBot } from "../build/bundle";
import { remapStack, type SourceMap } from "../build/sourcemap";
import { findMap } from "../maps";
import { EXAMPLES } from "../workspace/examples";
import { basename, type Path, type Workspace } from "../workspace/store";
import type { ArenaSettings } from "./settings";

export const BOT_COLORS = [
  "#4fc3f7", "#ef5350", "#ffca28", "#66bb6a", "#ab47bc", "#ff7043", "#26c6da", "#ec407a", "#d4e157", "#8d6e63",
];

export interface BotInfo {
  readonly id: BotId;
  readonly name: string;
  readonly path: Path;
  readonly color: string;
  readonly player: boolean;
}

export type MatchStatus = "idle" | "building" | "running" | "finished" | "failed";
export type Speed = number | "max";

/** How far the simulation may run ahead of playback, in frames (30 s). */
const MAX_AHEAD = TICKS_PER_SECOND * 30;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs a local test match (design §8.3): builds the bots, runs the simulation in the
 * background with one Web Worker per bot, and keeps frames for playback.
 */
export class MatchController {
  status: MatchStatus = "idle";
  error: string | null = null;
  map: GameMap | null = null;
  bots: BotInfo[] = [];
  frames: Frame[] = [];
  logs: MatchLogLine[] = [];
  result: MatchResult | null = null;

  /** Playback position in frames (fractional, for smooth interpolation). */
  cursor = 0;
  paused = false;
  speed: Speed = 1;

  private runner: MatchRunner | null = null;
  private disposed = false;

  get simulationDone(): boolean {
    return this.status === "finished";
  }

  get currentFrame(): Frame | undefined {
    return this.frames[Math.floor(this.cursor)];
  }

  async start(settings: ArenaSettings, workspace: Workspace): Promise<void> {
    this.status = "building";
    const entries = [settings.player, ...settings.opponents];
    this.bots = entries.map((path, id) => ({
      id,
      path,
      name: `${basename(path).replace(/\.(ts|js)$/, "")}${id === 0 ? " (you)" : ` #${id}`}`,
      color: BOT_COLORS[id % BOT_COLORS.length]!,
      player: id === 0,
    }));

    // Build each distinct bot once.
    await workspace.flush();
    const files = workspace.snapshot();
    for (const e of EXAMPLES) files.set(e.path, e.content);
    const builds = new Map<Path, { code: string; map: SourceMap }>();
    for (const path of new Set(entries)) {
      const out = await bundleBot(path, files);
      if (this.disposed) return;
      if (!out.ok) return this.fail(`Build failed for ${path}:\n${out.errors.join("\n")}`);
      builds.set(path, out);
    }

    const mapData = findMap(settings.map);
    let sim: Simulation;
    try {
      sim = new Simulation({ map: mapData, botCount: entries.length, seed: settings.seed, tickLimit: settings.tickLimit });
    } catch (err) {
      return this.fail(err instanceof Error ? err.message : String(err));
    }
    this.map = sim.map;
    this.frames = [sim.frame()];
    const conns = entries.map(
      () => new WorkerConnection(() => new Worker(new URL("./botWorker.ts", import.meta.url), { type: "module" })),
    );
    // Error stacks point into the bundle; show the player's files and lines instead.
    const onLog = (line: MatchLogLine) => {
      const map = builds.get(entries[line.botId]!)?.map;
      this.logs.push(map ? { ...line, text: remapStack(line.text, map) } : line);
    };
    this.runner = new MatchRunner(sim, conns, { onLog });
    this.status = "running";
    await this.runner.start(entries.map((p) => builds.get(p)!.code));

    while (!sim.over && !this.disposed) {
      if (this.frames.length - this.cursor > MAX_AHEAD) {
        await sleep(50);
        continue;
      }
      const out = await this.runner.step();
      this.frames.push(out.frame);
    }
    if (this.disposed) return;
    this.result = await this.runner.finish();
    this.status = "finished";
  }

  /** Advance playback by real elapsed time. */
  advance(seconds: number): void {
    const last = Math.max(0, this.frames.length - 1);
    if (this.paused) return;
    if (this.speed === "max") this.cursor = last;
    else this.cursor = Math.min(last, this.cursor + seconds * TICKS_PER_SECOND * this.speed);
  }

  /** Pause and move one tick forward. */
  stepFrame(): void {
    this.paused = true;
    this.cursor = Math.min(Math.max(0, this.frames.length - 1), Math.floor(this.cursor) + 1);
  }

  /** True once playback has reached the end of a finished match. */
  get playbackDone(): boolean {
    return this.status === "finished" && Math.floor(this.cursor) >= this.frames.length - 1;
  }

  dispose(): void {
    this.disposed = true;
    this.runner?.dispose();
  }

  fail(message: string): void {
    this.status = "failed";
    this.error = message;
    this.logs.push({ tick: 0, botId: 0, level: "system", text: message });
  }
}

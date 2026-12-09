import { describe, expect, it, vi } from "vitest";
import { Simulation } from "@roboscript/engine";
import { InProcessConnection, MatchRunner, type MatchLogLine } from "@roboscript/runtime";
import { MAPS } from "../maps";
import { remapStack, SourceMap } from "./sourcemap";

// In Node, esbuild-wasm runs without a wasm URL or a worker.
vi.mock("esbuild-wasm", async (load) => {
  const real = await load<typeof import("esbuild-wasm")>();
  return { ...real, initialize: () => Promise.resolve() };
});
const { bundleBot } = await import("./bundle");

const FILES = new Map([
  [
    "bots/my-bot.ts",
    [
      'import { Robot } from "roboscript";',
      'import { explode } from "./util";',
      "",
      "export default class MyBot extends Robot {",
      "  override onTick(): void {",
      "    if (this.tick === 2) explode(this.tick);",
      "  }",
      "}",
    ].join("\n"),
  ],
  [
    "bots/util.ts",
    [
      "export function explode(tick: number): never {",
      "  const why: string = `tick ${tick}`;",
      "  throw new Error(`boom at ${why}`);",
      "}",
    ].join("\n"),
  ],
]);

describe("runtime error stacks", () => {
  it("point at the player's files and lines, without runtime frames", async () => {
    const out = await bundleBot("bots/my-bot.ts", FILES);
    if (!out.ok) throw new Error(out.errors.join("\n"));

    const logs: MatchLogLine[] = [];
    const sim = new Simulation({ map: MAPS[0]!, botCount: 2, seed: 1 });
    const runner = new MatchRunner(sim, [new InProcessConnection(), new InProcessConnection()], {
      onLog: (l) => logs.push(l),
    });
    await runner.start([out.code, out.code]);
    for (let i = 0; i < 3; i++) await runner.step();
    runner.dispose();

    const error = logs.find((l) => l.botId === 0 && l.level === "error");
    expect(error?.text).toContain("roboscript-bot.js");
    const text = remapStack(error!.text, out.map).split("\n");
    expect(text[0]).toBe("onTick: Error: boom at tick 2");
    expect(text[1]).toMatch(/^\s+at explode \(bots\/util\.ts:3:\d+\)$/);
    expect(text[2]).toMatch(/^\s+at MyBot\.onTick \(bots\/my-bot\.ts:6:\d+\)$/);
    expect(text).toHaveLength(3);
  });
});

describe("SourceMap", () => {
  it("decodes VLQ mappings, including negative deltas and multi-digit values", () => {
    // Line 1: col 0 → a.ts 1:1, col 4 → a.ts 1:3. Line 2: col 2 → b.ts 17:1 (16 lines down: "gB").
    // Line 3: col 0 → b.ts 16:1 (one line back up: "D").
    const map = new SourceMap({ sources: ["ns:a.ts", "ns:b.ts"], mappings: "AAAA,IAAE;ECgBF;AADA" });
    expect(map.find(1, 1)).toEqual({ source: "a.ts", line: 1, column: 1 });
    expect(map.find(1, 7)).toEqual({ source: "a.ts", line: 1, column: 3 });
    expect(map.find(2, 5)).toEqual({ source: "b.ts", line: 17, column: 1 });
    expect(map.find(3, 1)).toEqual({ source: "b.ts", line: 16, column: 1 });
    expect(map.find(9, 1)).toBeNull();
  });

  it("leaves text without bot frames alone", () => {
    const map = new SourceMap({ sources: [], mappings: "" });
    expect(remapStack("hello\n    at somewhere (x.js:1:1)", map)).toBe("hello\n    at somewhere (x.js:1:1)");
  });
});

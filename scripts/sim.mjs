// Headless match runner for balance work: plays seeded matches between bots and
// reports how long they last and when the fighting happens.
//
//   node scripts/sim.mjs [--matches 10] [--lineup rusher,sentinel] [--bots 10] [--maps crossroads,bunkers]
//
// Bots are built from packages/client/src/examples/<name>.ts (or any .ts path).
// The engine and runtime are bundled from source, so edits to constants.ts take
// effect on the next run.
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const esbuild = createRequire(join(root, "packages/client/package.json"))("esbuild-wasm");

const { values: opts } = parseArgs({
  options: {
    matches: { type: "string", default: "10" },
    lineup: { type: "string", default: "rusher,sentinel" },
    bots: { type: "string", default: "10" },
    maps: { type: "string", default: "crossroads,bunkers" },
  },
});

// The engine and runtime, bundled for Node from source.
const out = mkdtempSync(join(tmpdir(), "roboscript-sim-"));
await esbuild.build({
  stdin: {
    contents: `export * from "@roboscript/engine"; export * from "@roboscript/runtime";`,
    resolveDir: root,
    loader: "ts",
  },
  alias: {
    "@roboscript/engine": "./packages/engine/src/index.ts",
    "@roboscript/runtime": "./packages/runtime/src/index.ts",
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: join(out, "lib.mjs"),
  logLevel: "error",
});
const lib = await import(pathToFileURL(join(out, "lib.mjs")).href);

// Bots, built the same way the client builds them.
const roboscriptPlugin = {
  name: "roboscript",
  setup(build) {
    build.onResolve({ filter: /^roboscript$/ }, () => ({ path: "roboscript", namespace: "roboscript" }));
    build.onLoad({ filter: /.*/, namespace: "roboscript" }, () => ({ contents: "module.exports = __roboscript;", loader: "js" }));
  },
};
async function buildBot(name) {
  const file = existsSync(name) ? resolve(name) : join(root, "packages/client/src/examples", `${name}.ts`);
  const result = await esbuild.build({
    entryPoints: [file],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "__bot",
    keepNames: true,
    plugins: [roboscriptPlugin],
    logLevel: "error",
  });
  return result.outputFiles[0].text;
}

const lineup = opts.lineup.split(",");
const code = Object.fromEntries(await Promise.all(lineup.map(async (n) => [n, await buildBot(n)])));
const botCount = Number(opts.bots);
const maps = opts.maps.split(",").map((m) =>
  lib.parseMap(m, readFileSync(join(root, "packages/client/src/maps", `${m}.txt`), "utf8")));

const tps = lib.TICKS_PER_SECOND;
const secs = (t) => (t / tps).toFixed(0);
const rows = [];
for (const map of maps) {
  for (let m = 0; m < Number(opts.matches); m++) {
    const seed = 1000 + m;
    const names = Array.from({ length: botCount }, (_, i) => lineup[i % lineup.length]);
    const sim = new lib.Simulation({ map, botCount, seed });
    const runner = new lib.MatchRunner(sim, names.map(() => new lib.InProcessConnection()), { onLog: () => {} });
    await runner.start(names.map((n) => code[n]));
    let firstShot = null;
    let shots = 0;
    let hits = 0;
    const shootingTicks = new Set();
    while (!sim.over) {
      const { frame } = await runner.step();
      if (frame.shots.length > 0) {
        firstShot ??= frame.tick;
        shootingTicks.add(Math.floor(frame.tick / tps));
      }
      shots += frame.shots.length;
      hits += frame.shots.filter((s) => s.hit).length;
    }
    const result = await runner.finish();
    runner.dispose();
    const elims = result.placements.map((p) => p.eliminatedTick).filter((t) => t !== null).sort((a, b) => a - b);
    const winner = result.placements.filter((p) => p.place === 1).map((p) => names[p.id]);
    rows.push({ map: map.name, seed, ticks: result.ticks, firstShot, elims, shots, hits, busy: shootingTicks.size, winner });
    console.log(
      `${map.name.padEnd(10)} seed ${seed}  ${secs(result.ticks).padStart(4)}s` +
      `  first shot ${firstShot === null ? "-" : secs(firstShot) + "s"}` +
      `  eliminations at ${elims.map(secs).join(",")}s` +
      `  ${shots} shots (${shots ? Math.round((hits / shots) * 100) : 0}% hit)` +
      `  shooting in ${Math.round((shootingTicks.size / (result.ticks / tps)) * 100)}% of seconds` +
      `  winner ${winner.join("+")}${result.ticks >= sim.tickLimit ? " (time limit)" : ""}`,
    );
  }
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
const lengths = rows.map((r) => r.ticks / tps);
const half = rows.map((r) => r.elims[Math.floor(r.elims.length / 2)] / tps).filter((x) => !Number.isNaN(x));
console.log(
  `\n${rows.length} matches, ${botCount} bots (${lineup.join(", ")}), ${tps} TPS` +
  `\n  length: median ${median(lengths).toFixed(0)}s, min ${Math.min(...lengths).toFixed(0)}s, max ${Math.max(...lengths).toFixed(0)}s` +
  `\n  first shot: median ${median(rows.map((r) => (r.firstShot ?? r.ticks) / tps)).toFixed(0)}s` +
  `\n  half the lobby gone by: median ${median(half).toFixed(0)}s` +
  `\n  hit the time limit: ${rows.filter((r) => r.ticks >= 4500).length}/${rows.length}`,
);

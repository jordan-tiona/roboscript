// Headless match runner for balance work: plays seeded matches between bots and
// reports how long they last and when the fighting happens.
//
//   node scripts/sim.mjs [--matches 10] [--lineup rusher,sentinel] [--bots 10] [--maps "Outskirts,Old Town"] [--no-zone]
//
// Bots are built from packages/client/src/examples/<name>.ts (or any .ts path).
// Maps are the client's map list (all of them by default). The engine and runtime
// are bundled from source, so edits to constants.ts take effect on the next run.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { esbuild, loadEngine, root } from "./load-engine.mjs";

const { values: opts } = parseArgs({
  options: {
    matches: { type: "string", default: "10" },
    lineup: { type: "string", default: "rusher,sentinel" },
    bots: { type: "string", default: "10" },
    maps: { type: "string", default: "" },
    "no-zone": { type: "boolean", default: false },
  },
});

const lib = await loadEngine();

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
const maps = opts.maps
  ? opts.maps.split(",").map((name) => {
    const m = lib.MAPS.find((x) => x.name.toLowerCase() === name.trim().toLowerCase());
    if (!m) throw new Error(`no map "${name}"; maps: ${lib.MAPS.map((x) => x.name).join(", ")}`);
    return m;
  })
  : lib.MAPS;

const tps = lib.TICKS_PER_SECOND;
const secs = (t) => (t / tps).toFixed(0);
const rows = [];
for (const map of maps) {
  for (let m = 0; m < Number(opts.matches); m++) {
    const seed = 1000 + m;
    const names = Array.from({ length: botCount }, (_, i) => lineup[i % lineup.length]);
    const sim = new lib.Simulation({ map, botCount, seed, ...(opts["no-zone"] ? { zone: [] } : {}) });
    let overruns = 0;
    const onLog = (l) => {
      if (l.level === "system") overruns++;
    };
    const runner = new lib.MatchRunner(sim, names.map(() => new lib.InProcessConnection()), { onLog });
    const t0 = performance.now();
    await runner.start(names.map((n) => code[n]));
    let firstShot = null;
    let shots = 0;
    let hits = 0;
    const shootingSeconds = new Set();
    let zoneDeaths = 0;
    let prev = sim.frame();
    while (!sim.over) {
      const { frame } = await runner.step();
      // A bot that died outside the safe circle is counted as killed by the zone.
      for (const b of frame.bots) {
        if (!b.alive && prev.bots[b.id].alive && !lib.insideCircle(frame.zone, b)) zoneDeaths++;
      }
      prev = frame;
      if (frame.shots.length > 0) {
        firstShot ??= frame.tick;
        shootingSeconds.add(Math.floor(frame.tick / tps));
      }
      shots += frame.shots.length;
      hits += frame.shots.filter((s) => s.hit).length;
    }
    const wall = (performance.now() - t0) / 1000;
    const result = await runner.finish();
    runner.dispose();
    const elims = result.placements.map((p) => p.eliminatedTick).filter((t) => t !== null).sort((a, b) => a - b);
    const winner = result.placements.filter((p) => p.place === 1).map((p) => names[p.id]);
    const timedOut = result.ticks >= sim.tickLimit;
    rows.push({ ticks: result.ticks, firstShot, elims, timedOut, overruns, zoneDeaths, winner });
    console.log(
      `${map.name.padEnd(10)} seed ${seed}  ${secs(result.ticks).padStart(4)}s` +
      `  first shot ${firstShot === null ? "-" : secs(firstShot) + "s"}` +
      `  eliminations at ${elims.map(secs).join(",")}s (${zoneDeaths} by the zone)` +
      `  ${shots} shots (${shots ? Math.round((hits / shots) * 100) : 0}% hit)` +
      `  shooting in ${Math.round((shootingSeconds.size / (result.ticks / tps)) * 100)}% of seconds` +
      `  winner ${winner.join("+")}${timedOut ? " (time limit)" : ""}` +
      `  [${wall.toFixed(1)}s to simulate${overruns ? `, ${overruns} CPU overruns` : ""}]`,
    );
  }
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : NaN;
};
const lengths = rows.map((r) => r.ticks / tps);
const half = rows.map((r) => r.elims[Math.floor(botCount / 2) - 1] / tps).filter((x) => !Number.isNaN(x));
console.log(
  `\n${rows.length} matches, ${botCount} bots (${lineup.join(", ")}), ${tps} TPS` +
  `\n  length: median ${median(lengths).toFixed(0)}s, min ${Math.min(...lengths).toFixed(0)}s, max ${Math.max(...lengths).toFixed(0)}s` +
  `\n  first shot: median ${median(rows.map((r) => (r.firstShot ?? r.ticks) / tps)).toFixed(0)}s` +
  `\n  half the lobby gone by: median ${half.length ? median(half).toFixed(0) + "s" : "-"} (${half.length}/${rows.length} matches got there)` +
  `\n  hit the time limit: ${rows.filter((r) => r.timedOut).length}/${rows.length}` +
  `\n  killed by the zone: ${rows.reduce((n, r) => n + r.zoneDeaths, 0)} of ${rows.reduce((n, r) => n + r.elims.length, 0)} eliminations` +
  `\n  wins: ${[...new Set(lineup)].map((n) => `${n} ${rows.reduce((k, r) => k + (r.winner.includes(n) ? 1 / r.winner.length : 0), 0).toFixed(1).replace(/\.0$/, "")}`).join(", ")}` +
  `\n  CPU overruns: ${rows.reduce((n, r) => n + r.overruns, 0)}`,
);

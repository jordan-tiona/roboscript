# roboscript

A free-for-all battle royale between bots scripted in JavaScript or TypeScript. A rewrite of [roboscript-v1](https://github.com/jordan-tiona/roboscript-v1); see [docs/design.md](docs/design.md) for the design.

## Development

Requires Node 24+ and pnpm 10+.

```sh
pnpm install
pnpm dev        # local editor + test arena at http://localhost:5173
pnpm test       # engine, runtime and map tests
pnpm typecheck
pnpm sim        # headless seeded matches between example bots; reports match length (options at the top of scripts/sim.mjs)
pnpm build
```

## Layout

| Package | What it is |
|---|---|
| `packages/engine` | The simulation: rules, maps, visibility, movement, combat. Pure TypeScript, no DOM or Node. |
| `packages/runtime` | The `Robot` base class bots extend, helpers (`goTo`, pathfinding), event dispatch, the bot worker, and the match runner with the CPU bucket. |
| `packages/client` | The web app: Monaco editor, workspace saved to IndexedDB, in-browser bot builds (esbuild-wasm), and the arena. |

`scripts/build-dts.mjs` generates the `roboscript` type definitions the editor uses from the runtime source (it runs before `dev` and `build`).

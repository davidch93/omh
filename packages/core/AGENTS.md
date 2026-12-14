# packages/core

Adds to the root `AGENTS.md`. Paths are under `src/`, and [architecture.md](../../docs/explanation/architecture.md) section 3 says what each module does.

## Layers

A file imports only from its own layer or a lower one. A new top-level module goes in this table and in `LAYERS` in `test/architecture.ts`. _(tested)_

| Layer          | Modules                                                                                                                          | May import                                                     |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Kernel         | `config.ts` (options and defaults), `graph/` (quest state, the edge table and `step`)                                            | the kernel and `zod`. Pure: no I/O, host, clock or randomness. |
| Infrastructure | `host/` (the port), `proc.ts` (the one spawner), `paths.ts` (OMH's directory), `git.ts` (git reads), `trace.ts` (the trace, #14) | the kernel. `host/` imports only its own files and `zod`.      |
| Runtime        | `runtime/`: `module.ts` (the `OmhModule` contract), `store.ts` (state on disk), the runner (#15)                                 | kernel, infrastructure                                         |
| Features       | `gate/`, `review/`, `verify/`, `context/`, `plan/`, `conductor.ts`, `scouts.ts`, `budget.ts`, `map.ts`, `report.ts` (#16–#31)    | all of the above, and other features while no cycle forms      |
| Composition    | `index.ts` (the public entry), `testing.ts` (`@omh/core/testing`), `plugin.ts` (`MODULES` and `start()`)                         | everything                                                     |

## The port

- `host/port.ts` is `HostPort`. `host/types.ts` holds its payload schemas and the `AGENT` and `PIN` constants. `host/scope.ts` is the `ScopedHost` a module gets as `ctx.host`. `host/fake.ts` is the in-memory host for tests.
- A port change also changes the fake and the adapter in the same PR (`tsc` shows where). The fake parses what a test emits with the port's schemas, as the adapter parses the host's, so keep its checks in step with the contract.

## Features

- A feature is one `OmhModule` in `MODULES`. It registers through `ctx.host` and dispatches events. It never sets the node (invariant 3).
- A feature that relies on a host behaviour no host check covers adds one to `packages/opencode2/host-check/checks.ts`.
- A feature that registers or transforms an agent maps its role to the agent id (`scouts.ts` puts the Scout on `explore`), and takes the display name and colour from `CAST`.
- Each format's owner: the plan file `plan/parse.ts`, state `runtime/store.ts`, the trace `trace.ts`, options `config.ts`.
- `index.ts` exports only what an adapter uses.

## Tests

`@omh/core/testing` holds the shared helpers: `createFakeHost()`, `questState()`, `configOf()`, `stopFacts()`, `joinFacts()`, `tempDir()` and `gitRepo()`, whose `git()` sets an author and turns commit signing off. Drive a feature through the fake host and assert on its call log.

`bench/` holds benchmarks, named `*.bench.ts` so that `bun test` and CI skip them. `bun run bench` times the tree hash on a generated 10 K-file repo: run it after a change to `treeHash`.

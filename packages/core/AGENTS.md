# packages/core

Adds to the root `AGENTS.md`. Paths are under `src/`, and [architecture.md](../../docs/explanation/architecture.md) section 3 says what each module does.

## Layers

A file imports only from its own layer or a lower one. A new top-level module goes in this table and in `LAYERS` in `test/architecture.ts`. _(tested)_

| Layer          | Modules                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | May import                                                                                    |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Kernel         | `config.ts` (options and defaults), `graph/` (quest state, the edge table and `step`)                                                                                                                                                                                                                                                                                                                                                                                            | the kernel and `zod`. Pure: no I/O, host, clock or randomness.                                |
| Infrastructure | `host/` (the port), `proc.ts` (the one spawner), `paths.ts` (OMH's directory), `files.ts` (the one writer of files), `git.ts` (git reads), `commands.ts` (a shell line's commands, and the words of each), `calls.ts` (what a hook read before a tool call, kept for its result), `text.ts` (text cut to fit a line, or marked as output), `share.ts` (one run for calls at once), `errors.ts` (reading a caught value), `trace/` (its rows in `rows.ts`, the file in `file.ts`) | the kernel. `host/` imports only its own files and `zod`.                                     |
| Runtime        | `runtime/`: `module.ts` (the contract with the features: `OmhModule`, `Runner`, `RunnerParts`), `store.ts` (state on disk), `runner.ts` (the one writer of state), `effects.ts` (runs an edge's effects), `ask.ts` (the question one asks), `queue.ts` (one queue per session), `hooks.ts` (the hooks that drive quests)                                                                                                                                                         | kernel, infrastructure                                                                        |
| Features       | `gate/` (the check and its receipts), `ship/` (the ship guard, which reads `gate/` and `review/`), `review/`, `verify/`, `conductor.ts`, `scouts.ts`, `readonly.ts` (the helpers' rules), `budget.ts` (the meter), `report/`                                                                                                                                                                                                                                                     | all of the above, but only `module.ts` of `runtime/`, and other features while no cycle forms |
| Composition    | `index.ts` (the public entry), `testing.ts` (`@omh/core/testing`), `plugin.ts` (`MODULES`, `wire()` and `start()`)                                                                                                                                                                                                                                                                                                                                                               | everything                                                                                    |

## The port

- `host/port.ts` is `HostPort`. `host/types.ts` holds its payload schemas and the `AGENT` constant. `host/scope.ts` is the `ScopedHost` a module gets as `ctx.host`. `host/fake.ts` is the in-memory host for tests.
- A port change also changes the fake and the adapter in the same PR (`tsc` shows where). The fake parses what a test emits with the port's schemas, as the adapter parses the host's, so keep its checks in step with the contract.

## Features

- A feature is one `OmhModule` in `MODULES`. It registers through `ctx.host`, and raises `shipped` (#19) through `ctx.runner`, whose type allows no other event: the runner raises the rest itself. Before it judges a push, the ship guard has the runner start the quest that a held prompt asked for, if the work has begun (`startNext`, #152). It never sets the node (invariant 3).
- A piece the runner calls, such as the stop facts, an effect, a notice or a question, lives in its feature and is wired in `wire()` in `plugin.ts`. `RunnerParts` types every piece, so a missing one fails `tsc`.
- Code the runner calls inside a dispatch (the facts, a notice) never awaits `ctx.runner` for the same session: it would wait behind itself. A long effect, such as `verify`, runs outside the queue, and returns its join for the runner to dispatch.
- A feature that relies on a host behaviour no host check covers adds one to the file for it in `packages/opencode2/host-check/checks/`.
- A feature that registers or transforms an agent maps its role to the agent id (`scouts.ts` puts the Scout on `explore`), and takes the display name and colour from `CAST`.
- A label or a question that names an agent takes `nameOf(role, "user")`. A text with a model among its readers, such as a notice's text or a refusal, says `the Critic`. A question is told to both: `questionFor` in `ship/verdict.ts` words it for each.
- Each format's owner: state `runtime/store.ts`, the trace `trace/file.ts`, the user's answer about the check `gate/kept-check.ts`, options `config.ts`.
- `index.ts` exports only what an adapter uses.

## Tests

`@omh/core/testing` holds the shared helpers: `createFakeHost()`, `questState()`, `configOf()`, `stopFacts()`, `joinFacts()`, `tempDir()`, `gitRepo()`, whose `git()` sets an author and turns commit signing off, and `linkedWorktree()`, another worktree of such a repo. Drive a feature through the fake host and assert on its call log.

`startOnFake()` starts OMH on the fake host in a new repo, or in the `repo` it is given, with `stubParts()` unless a test passes its own pieces, and gives the module context and the trace's rows. Its end fails the test if a text for a model held a character's name, or a label or a question named a role with no character beside it (#129). When the test's own assertion failed too, Bun hides both behind an empty `SuppressedError`: look for the wrong name first. A test that crosses features passes `wire` from `plugin.ts`, for OMH's own pieces. `userPrompt()` and `conductorIdle()` build the Conductor's prompts and stops in session `s1`, each prompt with a new id, since the scoped host drops a repeat. Of what OMH then did, `questOf()` gives the quest, `rowsOf()` the trace's rows of one kind, and `callsTo()` the calls of one port method. A helper for the suites of one feature alone goes in `src/testing/`, as `testing/ship.ts` does.

`scripts/` holds what a root script runs, outside `src/`: `bun run critic-brief` prints the Critic's first message and `submit` schema, and `bun run omh:report` the metrics report.

`bench/` holds benchmarks, named `*.bench.ts` so that `bun test` and CI skip them. `bun run bench` times the tree hash on a generated 10 K-file repo: run it after a change to `treeHash`.

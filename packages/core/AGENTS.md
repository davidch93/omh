# packages/core

Adds to the root `AGENTS.md`. Paths are under `src/`. Most files open with a comment on their job, so `head -3` on a folder's files gives you its map.

## Layers

A file imports only from its own layer or a lower one. `LAYERS` in `test/architecture.ts`, at the root of the repo, lists the modules of each, and a new top-level module goes there. _(tested)_

1. **Kernel**: `config.ts` and `graph/`. It imports only itself and `zod`, and is pure: no I/O, host, clock or randomness.
2. **Infrastructure**: `host/`, which imports only its own files and `zod`, `trace/`, and the shared helpers, such as `proc.ts`, `files.ts`, `text.ts`, `calls.ts` (keeps what a hook read until the call's result) and `share.ts` (one run for calls at once). Look among them before you write one.
3. **Runtime**: `runtime/`.
4. **Features**: `gate/`, `ship/`, `review/`, `verify/`, `conductor.ts` and the rest. One may import another while no cycle forms, and only `module.ts` of `runtime/`.
5. **Composition**: `plugin.ts` (`MODULES`, `wire()` and `start()`), `testing.ts`, and `index.ts`, which exports only what an adapter uses.

## Change the port

A change to `HostPort` (`host/port.ts`) also changes the fake and the adapter in the same PR: `tsc` shows where. The fake parses what a test emits with the port's schemas, as the adapter parses the host's, so keep its checks in step with the contract.

## Change a feature

- It registers through `ctx.host`. The one event it raises is `shipped`, through `ctx.runner`: the runner raises the rest itself.
- A piece the runner calls, such as the stop facts, an effect, a notice or a question, lives in its feature and is wired in `wire()`.
- Code the runner calls inside a dispatch (the facts, a notice) never awaits `ctx.runner` for the same session: it would wait behind itself. A long effect, such as `verify`, runs outside the queue, and returns its join for the runner to dispatch.
- When it relies on a host behaviour that no host check covers, add one in `packages/opencode2/host-check/checks/`.
- A label or a question names an agent with `nameOf(role, "user")`. A text with a model among its readers, such as a notice's text or a refusal, says `the Critic`. A question about a push has both readers, so `questionFor` in `ship/verdict.ts` words it for each.
- A feature that registers or transforms an agent takes its display name and colour from `CAST`, and maps its role to the agent id: the Scout is the host's `explore`.
- A slash command is an entry in `COMMANDS` in `slash-commands.ts`, its prompt's file in `packages/assets/prompts/commands/`, exported in `COMMAND_PROMPTS` in that package's `src/index.ts`, and a section and a row in `docs/reference/commands.md`.
- After a change to `treeHash`, run `bun run bench`, which CI skips.

## Tests

- `startOnFake()` from `@omh/core/testing` starts OMH on the fake host in a new repo. Assert on what came of it: `callsTo()` gives the calls of one port method, `rowsOf()` the trace's rows of one kind, and `questOf()` the quest.
- **It starts no feature, on stub pieces**, unless you pass them: `modules: [yours]`, or `modules: MODULES, parts: wire` from `plugin.ts` for a test that crosses features.
- **A prompt or a tool result whose `id` came before is dropped**, so build each with a helper of `testing/session.ts`, such as `userPrompt()` or `shell()`, which give a new one.
- **An empty `SuppressedError`** hides two failures: the test's own assertion, and a wrong name, which is a character's in a text for a model, or a bare role in a label or a question. Look for the wrong name first.
- Without OMH, `gitRepo()` and `tempDir()` give a real directory. Use that repo's `git()`, which sets an author and turns commit signing off.
- A helper for the suites of one feature alone goes in a file of its own in `testing/`, which the entry leaves out, as `testing/ship.ts` is.

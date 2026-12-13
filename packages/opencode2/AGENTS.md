# packages/opencode2

`@omh/opencode2`: `HostPort` on OpenCode 2.5, the plugin entry and the host check. It is the only package that imports an OpenCode package. It adds to the root `AGENTS.md`.

## Map

Under `src/`:

- `index.ts`: the plugin entry, a default `{ id, setup }`. It refuses an unsupported release, reads `OMH_DEBUG`, creates the host and calls core's `start()`.
- `host.ts`: wires `HostPort` from the modules below, and nothing else.
- `hooks/`: the `on*` hooks, one file per host hook family (`prompt`, `tools`, `idle`, `context`, `usage`), each built on `handlers.ts`. `inflight.ts` aborts a running hook's signal when the user interrupts.
- `vocabulary.ts`: the one map from OpenCode's tool names and argument keys to OMH's words.
- `experimental.ts`: every experimental OpenCode call, each behind one function.
- `agents.ts`, `rules.ts`: the agents OMH registers or transforms, and their permissions as host rules kept over the project's.
- `helpers.ts`: read-only helper sessions that answer through one `submit` tool.
- `ask.ts`, `commands.ts`, `queries.ts`: forms, slash commands, and what OMH asks of a session.
- `sessions.ts`, `events.ts`: session reads, and the host's event stream.
- `safety.ts`: `withHostSafety`, `withRefusals` and the payload validator.
- `shared.ts`: the registration primitives `once`, `shared`, `fanOut` and `both`.
- `debug.ts`: the debug log, written only when `OMH_DEBUG=1`.
- `version.ts`: the OpenCode releases the adapter loads on.
- `testing.ts`: for tests, `createStub()`, a stub of the plugin context, and `stubHost()`, the adapter's `HostPort` over it, with payload builders.

`host-check/` boots a real OpenCode with a stub model (`model.ts`), loads the adapter beside a probe plugin (`plugin/`), and runs `checks.ts`.

## Rules

- Import `@opencode/plugin` for types only. The host provides it, and refuses a plugin-local copy.
- Run every hook body inside `withHostSafety`, or `withRefusals` where a `ToolRefusal` must pass (rule 7). Parse each payload with core's schemas through the validator, which logs and drops one that fails.
- An OpenCode tool name or argument key goes in `vocabulary.ts`, and an experimental call in `experimental.ts`. A new host hook family is a new file in `hooks/` on `createHandlers`, plus one line in `host.ts`.
- A registration holds its host hook only while something needs it, so the plugin's stop leaves nothing behind and a reload starts with one of each.
- What the adapter expects of OpenCode was measured on 2.5.1, not read from its docs. The notes in `docs/explanation/spikes/` record it, and code that relies on a measurement cites its spike (#5–#8).
- Tests drive the adapter through `stubHost()` and the stub's hooks and events, never a running OpenCode.

## Host check

`bun run check` proves the adapter against the stub only. After a change here, and on each OpenCode release, also run:

```sh
bun run host-check [path/to/opencode]
```

A feature that starts to rely on a host behaviour no check covers adds one to `host-check/checks.ts`, named for the port methods it proves. [check-an-opencode-release.md](../../docs/how-to/check-an-opencode-release.md) explains how to read a failure and widen the supported range. [smoke-test.md](../../docs/how-to/smoke-test.md) covers what only a person can see in the TUI.

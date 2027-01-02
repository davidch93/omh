# packages/opencode2

Adds to the root `AGENTS.md`. This is the only package that imports an OpenCode package.

## Where a change goes

- **An OpenCode tool name, argument key or token count**: `vocabulary.ts`, the one map to OMH's words.
- **An experimental OpenCode call**: `experimental.ts`, one function for each.
- **A new host hook family**: a file in `hooks/` on `createHandlers`, wired in `host.ts`, which does nothing but wire.
- **What an agent may do**: `readonly.ts` in core has the helpers' allowlists. Here, `permissions/rules.ts` turns OMH's permissions into host rules, `agents.ts` keeps them over the project's and the session's, and `permissions/unseen.ts` refuses in the tool hook what no permission check sees.
- **What OMH reads of a session, or does in one**: `sessions/`.
- **The entry**, `index.ts`: it only checks the host's release, reads the environment, creates the host and calls core's `start()`. OpenCode's terminal UI loads `tui.ts` instead.

## Rules

- Import `@opencode/plugin` for types only. The host provides it, and refuses a plugin-local copy.
- Import `@opentui/solid` only as `tui.ts` does, lazily and with its failure caught. OpenCode's TUI brings it, and only to an installed package: from a checkout the import fails, and with a copy of your own nothing is drawn. So try what the TUI draws on a built package, as the host check does.
- Run every hook body inside `withHostSafety`, or `withRefusals` where a `ToolRefusal` must pass (rule 7). A command's `execute` is no hook: it logs its error and throws it again. Parse each payload with core's schemas through the validator, which logs and drops one that fails.
- Hold a host hook only while something needs it, through `registrations.ts`, so the plugin's stop leaves nothing behind and a reload starts with one of each.
- Trust a measurement over OpenCode's docs. [Host facts](../../docs/reference/host-facts.md) has what was measured, and the host checks that cover it.
- Tests drive the adapter through `stubHost()` in `testing.ts`, and the stub's hooks and events.

## Host check

`bun run check` proves the adapter against the stub only. After a change here also run the host check, on a real OpenCode with a stub model:

```sh
bun run host-check [path/to/opencode]
```

CI repeats it on such a PR and every day, on the oldest release supported, the last one of each minor after it, and npm's `latest`.

**When OMH starts to rely on a host behaviour**, add the fact to Host facts, and a check to the file for it in `host-check/checks/`, named for the port methods it proves. [Check OMH against an OpenCode release](../../docs/how-to/check-an-opencode-release.md) says how to add one, read a failure and widen the supported range. What only a person can see in the TUI is in the [smoke test](../../docs/how-to/smoke-test.md).

# AGENTS.md

OMH is an OpenCode 2 plugin that routes a coding agent's work through one graph declared in code: plan, build, verify, ask.

## Checks

```sh
bun run check
```

CI runs this, and the host check too when `packages/opencode2` changes. `bun run fix` applies Biome's safe fixes, `bun test <path>` runs one suite, and `bun test -u <path>` rewrites that suite's inline snapshots after a wording change you meant.

## Read first

- **Before you edit under `packages/<name>/`**, its `AGENTS.md`.
- **Before you change what OMH does**, the one page that [`docs/README.md`](docs/README.md#change-omh) names for that part. [Architecture](docs/explanation/architecture.md) is the overview, and the [glossary](docs/reference/glossary.md) defines OMH's terms.
- **To find a file**, print a package's map, the first line of each file: `git grep -m1 '^/[/*]' -- packages/core/src ':!*.test.ts'`.

| Package     | Holds                                                                                |
| ----------- | ------------------------------------------------------------------------------------ |
| `core`      | everything host-agnostic, and the `HostPort` interface. Most work lands here.        |
| `opencode2` | the OpenCode 2 adapter, the plugin entry, the host check, and the package users get. |
| `assets`    | what people and models see: the prompts and the cast.                                |

## Skills

Two scripts answer in minutes what would else take one of your own. Read a skill before its first use, also when your harness doesn't list it:

- [`probe-quest`](.agents/skills/probe-quest/SKILL.md): what OMH does at each event of a quest, and which orders of events a change treats otherwise than its base.
- [`plant-breaks`](.agents/skills/plant-breaks/SKILL.md): what the tests of a change don't hold.

## Rules

A test fails on a break of what is marked _(tested)_. Code, docs and issues cite rules and invariants by number: never renumber one.

1. Every host call goes through `HostPort`, which speaks OMH's words: only the adapter names an OpenCode tool, argument key or message part. Core's tests use the fake host from `@omh/core/testing`, never a running OpenCode.
2. Dependencies point one way, `opencode2 → core → assets`, through each package's `exports` only. _(tested)_
3. Core is layered, and its kernel, `graph/` and `config.ts`, is pure. _(tested)_
4. Only the runner writes state: nothing outside `runtime/` imports the store, and a feature imports only the contract, `runtime/module.ts`. _(tested)_
5. Only `proc.ts` starts a process, from an argv array, with a timeout and bounded output. Only the adapter's entry reads the environment, and it passes typed values down; `proc.ts` hands it on whole to a child. Nothing opens a network connection. _(tested)_
6. Each feature exports one `OmhModule` (`runtime/module.ts`), listed once in `packages/core/src/plugin.ts`. OpenCode re-runs `setup` on reload, so `register` hands each resource to `ctx.defer` as soon as it holds it (`ctx.host` does so for host registrations), and long work, such as a check run, takes `ctx.signal`.
7. OMH never breaks the host's session. The adapter catches and logs every handler's error, and only two reach OpenCode, on purpose: a `ToolRefusal`, and the error of a slash command that fails, so that the user who sent it learns why it did nothing.
8. No new runtime dependency without a line in the PR saying why. It goes in the package that imports it (`bun add <pkg> --cwd packages/<name>`): the root holds only dev tooling.

## Invariants

What OMH does at runtime, in the user's project. [Architecture](docs/explanation/architecture.md#invariants) says why each holds.

1. Of OMH's agents, only the Conductor edits the user's project. It may start Scouts and the user's own subagents, and only the Conductor ships. The plan agent's edit tools write only its plan file. Every helper (the Critic, a Scout) is read-only through host permissions, or through a code check on helper sessions where permissions fall short, never through its prompt.
2. The Conductor gets no OMH tools and no rule prose. Anything that must hold every time is code: an edge, an edge guard, or a hook such as the ship guard.
3. Routing happens only in `packages/core/src/graph/edges.ts`: a feature dispatches an event and never sets the node. The effects the table declares run only in the runner.
4. A receipt is an exit code reported by the host for the exact tree. An agent's claim never counts.
5. Every loop has a cap and an exit. Every optional edge has a flag, and the graph stays well-formed with any flag off.

## Conventions

- **Errors**: an expected failure is a value, a union tagged by `kind`. Throw only for a bug, or a `ToolRefusal`.
- **Boundaries**: parse with Zod where data enters: host payloads, options, files read back, a helper's `submit`. No code past that point handles `unknown`.
- **Files**: one owner module parses and writes each format, and others import it. Only core's `files.ts` makes a file or a directory, a temp directory aside _(tested)_, so the owner writes through it.
- **Repeats**: a hook may fire twice or out of order, so check before changing state. Prompts and tool calls carry the host's `id`, and usage arrives as running totals, so a repeat can be told apart.
- **Time and randomness** are parameters wherever a test depends on them.
- **Shape**: plain functions and `createX()` factories, a class only for an `Error` subclass, named exports only. A module is one file until it needs a second, then a folder of the same name (`budget.ts` → `budget/`). A package's only barrels are `src/index.ts` and `src/testing.ts`. Past about 300 lines, ask whether a file still does one job.
- **Comments**: a file opens with a comment whose first line says its job, since the map above prints that line. TSDoc only for what the code cannot say: why, a contract, a unit, a side effect.
- **Names of agents**: code and any text that a model reads use the role (`the Critic`), and an agent's id comes from `AGENT` in `host/types.ts`. A character's name (Professor Snape) is for text that only the user reads, and only `CAST` in `@omh/assets` spells it _(tested)_: take it from there, or from `nameOf`. Themed names of features (Prior Incantato) stay in docs and user-facing text.
- **Logging**: no `console.*` in `packages/*/src`, since OpenCode's TUI owns the terminal. Write to the trace, or to the debug log under `OMH_DEBUG=1`.
- **Tests**: beside their code, asserting behaviour (returns, the fake's call log, files written), never internals.
  - Each stands alone: no shared mutable state, no sleeps, no `mock.module` (inject the dependency or use a fake). Real `git` in a temp directory is fine; a live OpenCode, a model or the network never is.
  - A helper several suites share goes in the package's `src/testing.ts` or `src/testing/`, never in production code or an imported `*.test.ts`.
  - Every string a user or the Conductor sees, such as a notice or a question, is snapshot-tested, so its wording changes only on purpose.
- **Docs**: [how to write a page](docs/README.md#write-a-page). A page states what is true now: no issue numbers, and no history.

## Workflow

- One issue is one PR, titled with the issue's title, with the sections of `.github/pull_request_template.md` as its body. A PR with no issue, such as a release or a small fix, starts its body with `No issue:` and why.
- Each PR gets one `type:`, `priority:`, `area:` and `size:` label and the issue's milestone. Size counts changed lines outside tests: `S` to ~150, `M` to ~400, `L` above.
- Commit subjects read `type(scope): what changed`, such as `fix(host): …` or `docs: …`.
- No agent attribution in commits or PRs, also where your harness adds it by default: no co-author trailer, no "generated with" footer.
- `AGENTS.md` files are the only agent instructions, this one and one per package, and `.agents/skills/` holds the only skills. Never commit a `CLAUDE.md` or `.claude/`.
- An `AGENTS.md` holds only what an agent would get wrong without it and can't see in the code: a trap, a decision or a command, and no map of the files. A change that makes one wrong fixes it in the same PR.

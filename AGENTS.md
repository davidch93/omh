# AGENTS.md

OMH is an OpenCode 2 plugin that routes a coding agent's work through one graph declared in code: plan, build, verify, ask. Before you edit under `packages/<name>/`, read its `AGENTS.md`: it maps the package and adds its own rules.

## Checks

```sh
bun run check
```

CI runs exactly this: Biome, `tsc --noEmit` and `bun test`, four files at a time. A PR that changes `packages/opencode2` also gets the host check, on a real OpenCode. `bun run fix` applies Biome's safe fixes, `bun test <path>` runs one suite, and `bun test -u <path>` rewrites that suite's inline snapshots after a wording change you meant. Bun is pinned once, in `package.json`'s `packageManager`.

## Before you change code

- [`docs/reference/glossary.md`](docs/reference/glossary.md) defines OMH's terms and maps each themed name to its file.
- [`docs/explanation/architecture.md`](docs/explanation/architecture.md) is the overview. Read it before you change the graph, the runtime or a feature.
- [`docs/README.md`](docs/README.md#change-omh) names the one page to read for the part you change. Read that page, not all of `docs/`.

## Layout

- `packages/core` (`@omh/core`): everything host-agnostic, and the `HostPort` interface with its fake. Most work lands here.
- `packages/opencode2` (`@omh/opencode2`): the OpenCode 2 adapter, the plugin entry, the host check, and `bun run pack`, which builds the package users install ([release guide](docs/how-to/release.md)).
- `packages/assets` (`@omh/assets`): what people and models see: the prompts and the cast, with no logic beyond how a name is written.
- `test/architecture.test.ts`: checks each rule marked _(tested)_ across the repo.
- `.github/assets`: the logo and the README's images, where an owl without its check is a push that OMH holds, gold is proof and coral is held. `packages/assets` holds only what OMH ships.

A dependency goes in the package that imports it (`bun add <pkg> --cwd packages/<name>`). The root holds only dev tooling.

## Rules

Code, docs and issues cite rules and invariants by number: never renumber one.

1. Every host call goes through `HostPort`, which speaks OMH's words: only the adapter names an OpenCode tool, argument key or message part, and core's `host/` imports only its own files and `zod`. Core's tests use the fake host from `@omh/core/testing`, never a running OpenCode. _(the `host/` seal is tested)_
2. Dependencies point one way, `opencode2 → core → assets`, through each package's `exports` only. _(tested, and the isolated install refuses an undeclared import)_
3. Core is layered, and its kernel, `graph/` and `config.ts`, is pure. _(tested)_
4. Only the runner writes state: nothing outside `runtime/` imports the store, and a feature imports only the contract, `runtime/module.ts`. _(tested)_
5. Only `proc.ts` starts a process, from an argv array, with a timeout and bounded output. Only the adapter's entry reads the environment, and it passes typed values down; `proc.ts` hands it on whole to a child. Nothing opens a network connection. _(tested)_
6. Each feature exports one `OmhModule` (`runtime/module.ts`), listed once in `packages/core/src/plugin.ts`. OpenCode re-runs `setup` on reload, so `register` hands each resource to `ctx.defer` as soon as it holds it (`ctx.host` does so for host registrations), and long work, such as a check run, takes `ctx.signal`. An adapter only checks the host's release, creates its host and calls `start()`.
7. OMH never breaks the host's session. The adapter catches and logs every handler's error, and only two reach OpenCode, on purpose: a `ToolRefusal`, and the error of a slash command that fails, which is logged too. The user sent that command, so OpenCode tells them why it did nothing.
8. No new runtime dependency without a line in the PR saying why.

## Invariants

What OMH does at runtime, in the user's project. [`architecture.md`](docs/explanation/architecture.md#invariants) says why each holds.

1. Of OMH's agents, only the Conductor edits the user's project. It may start Scouts and the user's own subagents, and only the Conductor ships. The plan agent's edit tools write only its plan file. Every helper (the Critic, a Scout) is read-only through host permissions, or through a code check on helper sessions where permissions fall short, never through its prompt.
2. The Conductor gets no OMH tools and no rule prose. Anything that must hold every time is code: an edge, an edge guard, or a hook such as the ship guard.
3. Routing happens only in `packages/core/src/graph/edges.ts`: a feature dispatches an event and never sets the node. The effects the table declares run only in the runner.
4. A receipt is an exit code reported by the host for the exact tree. An agent's claim never counts.
5. Every loop has a cap and an exit. Every optional edge has a flag, and the graph stays well-formed with any flag off.

## Conventions

- **Errors**: an expected failure is a value, a union tagged by `kind`. Throw only for a bug, or a `ToolRefusal`.
- **Boundaries**: parse with Zod where data enters: host payloads, options, files read back, a helper's `submit`. No code past that point handles `unknown`.
- **Formats**: each file OMH reads or writes has one owner module that parses and writes it, and other modules import that owner. The owner writes through core's `files.ts`, the only module that makes a file or a directory, a temp directory aside: for the user's account alone. _(tested)_
- **Repeats**: a hook may fire twice or out of order, so check before changing state. Prompts and tool calls carry the host's `id`, and usage arrives as running totals, so a repeat can be told apart.
- **Time and randomness** are parameters wherever a test depends on them.
- **Shape**: plain functions and `createX()` factories, a class only for an `Error` subclass, named exports only. No `index.ts` inside a folder: a package's only barrels are `src/index.ts` and `src/testing.ts`.
- **Size**: a module is one file until it needs a second, then a folder of the same name (`budget.ts` → `budget/`). Past about 300 lines, ask whether a file still does one job.
- **Names** say what the code does. Themed names (Prior Incantato, Time-Turner) belong in docs and user-facing text only.
- **Agents**: an id is a plain role word (`conductor`, `critic`), or the host's id for a host agent OMH names (`plan`, `explore`), and a constant in `host/types.ts`, never a literal elsewhere. A persona comes from the cast in `@omh/assets` and is for the user alone: `<Character> — <Role>` as a display name, and `<Character> (<Role>)`, from `nameOf`, in a label or a question. It is never in an id or a file name, since ids reach `@mentions` and the user's config, nor in a text that a model reads, such as a prompt, a notice's text or a refusal: those say `the Critic`. _(tested)_
- **TSDoc**: none where the name and types say it all. Otherwise one or two lines on what the code cannot say: why, a contract, a unit, a side effect.
- **Logging**: no `console.*` in `packages/*/src`, since OpenCode's TUI owns the terminal. Write to the trace, or to the debug log under `OMH_DEBUG=1`.
- **Tests**:
  - Beside their code (`step.ts` → `step.test.ts`), asserting behaviour (returns, the fake's call log, files written), never internals.
  - Each stands alone: no shared mutable state, no sleeps, no `mock.module` (inject the dependency or use a fake). Real `git` in a temp directory is fine; a live OpenCode, a model or the network never is.
  - A helper several suites share goes in the package's `src/testing.ts` (or `src/testing/`), never in production code or an imported `*.test.ts`.
  - Every string a user or the Conductor sees, such as a notice or a question, is snapshot-tested, so its wording changes only on purpose.
- **Docs** follow [Diátaxis](https://diataxis.fr): each page is a tutorial, how-to guide, reference or explanation, in that folder under `docs/`, and listed in `docs/README.md`, which says how to write one. A page states what is true now: no issue numbers, and no history.

## Workflow

- One issue is one PR, titled with the issue's title, with the sections of `.github/pull_request_template.md` as its body. A PR with no issue, such as a release or a small fix, starts its body with `No issue:` and why.
- Each PR gets one `type:`, `priority:`, `area:` and `size:` label and the issue's milestone. Size counts changed lines outside tests: `S` to ~150, `M` to ~400, `L` above.
- Commit subjects read `type(scope): what changed`, such as `fix(host): …` or `docs: …`.
- No agent attribution in commits or PRs: no co-author trailer, no "generated with" footer.
- `AGENTS.md` files are the only agent instructions: this one and one per package. Never commit a `CLAUDE.md` (`.gitignore` lists it). A change that makes an `AGENTS.md` wrong fixes it in the same PR.

One command runs what CI runs: `bun run check`.

It runs Biome, `tsc --noEmit` and `bun test`. `bun run fix` applies Biome's safe fixes. Bun's version is pinned once, in `package.json` (`packageManager`).

`bun run host-check` loads the adapter into a real OpenCode with a stub model, and checks each host behaviour OMH relies on. CI does not run it. Run it after a change to `packages/opencode2` and on each OpenCode release ([how-to](docs/how-to/check-an-opencode-release.md)). A feature that starts to rely on a new host behaviour adds a check there.

## Layout

Three Bun workspaces, all private. Dependencies point one way, `opencode2 → core → assets`, and only through each package's `exports`.

| Package                                 | Holds                                                                                                             | Entries                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `packages/core` (`@omh/core`)           | Everything host-agnostic, and the `HostPort` interface with its fake. Most work lands here.                       | `.`, and `./testing` for tests only |
| `packages/opencode2` (`@omh/opencode2`) | The OpenCode 2 adapter, the plugin entry and the host check: the only package that imports an OpenCode package.   | `.`                                 |
| `packages/assets` (`@omh/assets`)       | What people and models see, with no logic: `prompts/` and the cast of display names and colours in `src/cast.ts`. | `.`                                 |

A dependency goes in the package that imports it (`bun add <pkg> --cwd packages/<name>`). The root holds only dev tooling.

In the adapter, `host.ts` only wires `HostPort` from one module per concern. `hooks/` holds the seven `on*` hooks, one file per host hook family, and `vocabulary.ts` is the one map from OpenCode's tool names and argument keys to OMH's words.

Core is layered. A file imports only from its own layer or a lower one.

| Layer          | Under `packages/core/src/`                                                                                          | May import                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Kernel         | `config.ts`, `graph/`                                                                                               | the kernel and `zod` only. Pure: no I/O, host, clock or randomness.    |
| Infrastructure | `host/`, `proc.ts`, `git.ts`, `paths.ts`, `trace.ts`                                                                | the kernel, except `host/`, which imports only its own files and `zod` |
| Runtime        | `runtime/`                                                                                                          | kernel, infrastructure                                                 |
| Features       | `gate/`, `review/`, `verify/`, `context/`, `plan/`, `conductor.ts`, `scouts.ts`, `budget.ts`, `map.ts`, `report.ts` | all of the above, and other features as long as no cycle forms         |
| Composition    | `index.ts`, `testing.ts`, `plugin.ts`                                                                               | everything                                                             |

A new top-level module goes in this table and in `LAYERS` in `test/architecture.ts`.

## Rules

1. Every host call goes through `HostPort`, and `HostPort` speaks OMH's words. The adapter turns OpenCode's tool names, argument keys and message parts into the fields core reads, so no core file names one. `host/` imports only its own files and `zod`. Tests use the fake from `@omh/core/testing` and never need a running OpenCode. _(the `host/` seal is tested)_
2. Dependencies point one way, `opencode2 → core → assets`, through public entries only. _(tested, and the isolated install refuses an undeclared one)_
3. Core is layered, and `graph/` and `config.ts` are pure. _(tested)_
4. Only the runner writes state: nothing outside `runtime/` imports the store. _(tested)_
5. Only `proc.ts` starts a process, always from an argv array, with a timeout and with its output bounded. Only the adapter's entry reads the environment, and it passes typed values down. _(tested)_
6. Each feature exports one `OmhModule` (the contract in `runtime/module.ts`), listed once in `packages/core/src/plugin.ts`. OpenCode re-runs `setup` on reload, so `register` hands each resource to `ctx.defer` as soon as it holds it (`ctx.host` does this for every host registration), and long work, such as a check run, takes `ctx.signal`. An adapter only checks the host's release, creates its host and calls `start()`.
7. OMH never breaks the host's session. The adapter catches and logs every handler's error, and only `ToolRefusal` reaches OpenCode, on purpose.
8. No new runtime dependency without a line in the PR saying why.

## Invariants

These describe what OMH does at runtime, in the user's project, and hold on top of the rules. [`docs/explanation/architecture.md`](docs/explanation/architecture.md) explains the graph and why each invariant holds, and [`docs/reference/glossary.md`](docs/reference/glossary.md) defines its terms. Read both before your first change.

1. Only the Conductor edits the user's project. The plan agent writes only its plan file. Every helper is read-only through host permissions, or through a code check on helper sessions where permissions fall short, never through its prompt.
2. The Conductor gets no OMH tools and no rule prose. Anything that must hold every time is code: an edge, an edge guard, or a hook such as the ship guard.
3. Routing happens only in `packages/core/src/graph/edges.ts`: a feature dispatches an event and never sets the node. The effects the table declares run only in the runner.
4. A receipt is an exit code reported by the host for the exact tree. An agent's claim never counts.
5. Every loop has a cap and an exit. Every optional edge has a flag, and the graph stays well-formed with any flag off.

## Conventions

- **Errors**: an expected failure is a value, a union tagged by `kind`, never a throw. Throw only for a bug, or a `ToolRefusal`.
- **Boundaries**: data is parsed with Zod where it enters: host payloads, options, files read back, and a helper's `submit`. No code past that point handles `unknown`.
- **Formats**: each file OMH reads or writes has exactly one module that parses and writes it: the plan file `plan/parse.ts`, state `runtime/store.ts`, the trace `trace.ts`, options `config.ts`. A new format gets its own owner, and any other module that needs the file imports that owner.
- **Repeats**: a hook may fire twice or out of order, so check before changing state. A prompt and a tool call carry the host's `id`, and usage arrives as running totals, so a repeat can be told apart.
- **Time and randomness** are parameters wherever a test depends on them.
- **Shape**:
  - Plain functions and `createX()` factories; a class only for an `Error` subclass.
  - Named exports only.
  - No `index.ts` inside a folder: import the file you need. Each package's `src/index.ts`, and its `src/testing.ts` if it has one, are its only barrels.
- **Names** say what the code does:
  - Themed names (Sorting Hat, Time-Turner, Obliviate) belong in docs and user-facing text, and the [glossary](docs/reference/glossary.md) maps each one to its file.
  - An agent's id is its plain role word: `conductor` and `critic` for the agents OMH registers. A host agent OMH transforms keeps the host's id (`plan`, `explore`). Every id is a constant in `host/types.ts`, never a string literal elsewhere.
  - An agent's persona appears only in its display name, written `<Character> — <Role>`. The names live in the cast in `@omh/assets`, keyed by role. The feature that registers or transforms an agent maps its role to the agent id (`scouts.ts` puts the Scout on `explore`), so assets never spells a host id. A persona never appears in an id, a file name or a prompt, because ids appear in `@mentions`, the subagent tool and the user's config.
- **TSDoc**: none on a function whose name and types already say what it does. Otherwise one or two lines on what the code cannot say: why, a contract, a unit, a side effect. Never restate the code in prose; it goes stale.
- **Size**: a module is one file until it needs a second, then a folder of the same name (`budget.ts` → `budget/`). A file past about 300 lines prompts a review question: is it still one job?
- **Logging**: no `console.*` in `packages/*/src`, because OpenCode's TUI owns the terminal. OMH writes to the trace, or to the debug log when `OMH_DEBUG=1`.
- **Tests**:
  - A test sits beside its code (`step.ts` → `step.test.ts`). It asserts behaviour (returns, the fake's call log, files written), never internals. The one exception is the root `test/architecture.test.ts`, which checks the whole repo.
  - Each test stands alone, with no shared mutable state and no sleeps.
  - Real `git` in a temp directory is fine. A live OpenCode, a model or the network never is.
  - No module mocking (`mock.module`). Inject the dependency or use the fake host, because a mocked module ties the test to import paths.
  - A helper that several suites share, such as a `QuestState` builder, is test code. It lives in its package's `src/testing.ts`, or under `src/testing/` once that needs a second file, with `testing.ts` re-exporting it. It never goes in production code, or in a `*.test.ts` that another suite imports.
  - Every string a user or the Conductor sees, such as a notice, a question or `/map` output, is snapshot-tested, so its wording changes only on purpose.
- **Docs** follow [Diátaxis](https://diataxis.fr): each page is a tutorial, a how-to guide, reference or explanation, in that folder under `docs/`. [`docs/README.md`](docs/README.md) is the map.
- **Commits and PRs** carry no agent attribution: no co-author trailer and no "generated with" footer. One issue is one PR, titled with the issue's title.
- `AGENTS.md` is the only agent instructions file. Never commit a `CLAUDE.md`; `.gitignore` lists it.

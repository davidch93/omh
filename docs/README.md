<a href="../README.md"><picture>
<source media="(prefers-color-scheme: dark)" srcset="../.github/assets/logo-dark.svg">
<img src="../.github/assets/logo.svg" alt="OMH" width="150">
</picture></a>

# OMH docs

## Use OMH

| You want to                                         | Read                                               |
| --------------------------------------------------- | -------------------------------------------------- |
| try it for the first time                           | [Your first quest](tutorials/first-quest.md)       |
| tell OMH which command checks your project          | [Set the check](how-to/set-the-check.md)           |
| work in a second folder, or lead several sessions   | [Work in a git worktree](how-to/use-a-worktree.md) |
| look up an option or a model setting                | [Configuration](reference/configuration.md)        |
| know what the check may look like, and when it runs | [The check](reference/check.md)                    |
| know what the Critic reads, or pick its model       | [The Critic](reference/critic.md)                  |
| use `/ship` and `/fix-pr`                           | [Commands](reference/commands.md)                  |
| read what OMH recorded                              | [Files](reference/files.md)                        |
| measure OMH on your own work                        | [The metrics report](reference/report.md)          |
| find out what OMH can't do                          | [Known limits](reference/known-limits.md)          |
| decide whether to trust it                          | [Security](explanation/security.md)                |

## Change OMH

Start with [`AGENTS.md`](../AGENTS.md) for the rules, the [glossary](reference/glossary.md) for the terms, and [Architecture](explanation/architecture.md) for the overview. Then read only the page for the part you change. Paths are under `packages/core/src/` unless they name a package.

| You change                                               | Read first                                                                                                          |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `graph/`, `runtime/`, `verify/`                          | [The quest graph](explanation/quest-graph.md)                                                                       |
| `gate/`, `at-work.ts`                                    | [Receipts](explanation/receipts.md), [The check](reference/check.md)                                                |
| `ship/name-check.ts`                                     | [Which command is the check](explanation/receipts.md#which-command-is-the-check)                                    |
| the rest of `ship/`                                      | [The ship guard](explanation/ship-guard.md)                                                                         |
| `review/`, `packages/assets/prompts/critic.md`           | [Reviews](explanation/reviews.md), [The Critic](reference/critic.md)                                                |
| `conductor.ts`, `scouts.ts`, `readonly.ts`               | [Invariants 1 and 2](explanation/architecture.md#invariants)                                                        |
| `slash-commands.ts`, `packages/assets/prompts/commands/` | [Commands](reference/commands.md)                                                                                   |
| `runtime/store.ts`, `trace/`, `files.ts`, `budget.ts`    | [State on disk](explanation/state.md), [Files](reference/files.md)                                                  |
| `report/`                                                | [The metrics report](reference/report.md)                                                                           |
| an option in `config.ts`                                 | [Configuration](reference/configuration.md)                                                                         |
| `packages/opencode2`, `host/`, `untested.ts`             | [Host facts](reference/host-facts.md), [Check OMH against an OpenCode release](how-to/check-an-opencode-release.md) |
| what OMH runs, reads, keeps or sends                     | [Security](explanation/security.md)                                                                                 |

| You want to                      | Read                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------- |
| support a new OpenCode release   | [Check OMH against an OpenCode release](how-to/check-an-opencode-release.md) |
| try OMH by hand before a release | [Smoke-test OMH](how-to/smoke-test.md)                                       |
| publish a version                | [Release OMH](how-to/release.md)                                             |

## Write a page

These docs follow [Diátaxis](https://diataxis.fr). Each page is one of four kinds, and lives in that kind's folder:

| Folder         | A page here                                       |
| -------------- | ------------------------------------------------- |
| `tutorials/`   | teaches a newcomer by walking through one success |
| `how-to/`      | gets one task done                                |
| `reference/`   | states facts to look up                           |
| `explanation/` | says why OMH is built this way                    |

- **A page that does two jobs becomes two pages.** Add each new page to a table above.
- **Write what is true now.** History, issue numbers and old versions belong in git, the tracker and the [changelog](../CHANGELOG.md). Name a release only where OMH's supported range behaves in two ways.
- **State a fact once** and link to it. A fact about the code names the file that owns it.
- **Keep table cells short.** Biome pads each row to the longest cell, and agents pay for every space. Where one cell would hold more than a sentence or two, write a list.
- **Draw a diagram for a flow, not for a list.** Keep it under about ten nodes, label the edges in a few words, and mark the main path with `==>`. Give every colour a dark text, as the classes in [the quest graph](explanation/quest-graph.md) do, so that it reads in light and dark.
- **The README's images and the logo are in `.github/assets`**, since `packages/assets` holds only what OMH ships. In them, an owl without its check is a push that OMH holds, gold is proof and coral is held.

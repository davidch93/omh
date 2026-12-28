# Glossary

One entry per OMH term, with the file that owns it in parentheses. Paths are under `packages/core/src/` unless they name a package. [Architecture](../explanation/architecture.md) shows how the terms fit together.

A themed name (Prior Incantato, Time-Turner) appears only in docs and user-facing text. The code uses the plain name.

- **check** (`gate/check.ts`, `gate/kept-check.ts`): The one command that says whether the user's project is good. [Where OMH finds it](check.md#where-omh-finds-it). Not OMH's own `bun run check`.
- **Conductor** (`conductor.ts`): The user's main agent, and the only one that ships.
- **Critic** (`review/critic.ts`): The read-only agent that reviews what a push would publish.
- **edge guard** (`graph/edges.ts`, built from `graph/guards.ts`): The pure condition (`when`) that decides whether an edge of the graph is taken.
- **flag** (`config.ts`): A switch in the `flags` option. There is one, `critic`.
- **helper** (`review/critic.ts`, `scouts.ts`): A read-only session that works for the Conductor's: a Scout or the Critic. A subagent of the user's is none, since it may write.
- **host** (`host/port.ts`): OpenCode, as core sees it through `HostPort`.
- **meter** (`budget.ts`): Adds up each quest's tokens and cost for the trace. It sets no limit. Themed name: Time-Turner.
- **notice** (`verify/notices.ts`): A message that code posts into the Conductor's session. The user sees its one-line label, and the Conductor its text. A quiet one waits until the run has ended.
- **overhead** (`report/report.ts`): The time that OMH takes in a quest without finding anything, such as its own pass on a tree already checked. A review counts, whatever it finds.
- **persona** (`packages/assets/src/cast.ts`): An agent's themed name, for the user alone: `<Character> (<Role>)` in a label or a question.
- **quest** (`graph/quest.ts`): One task in a session, from its first prompt to `done`. Work after that goes on in a next one. [What starts and ends one](../explanation/quest-graph.md).
- **receipt** (`gate/record.ts`): A recorded run of the check: the command, the exit code, and the tree it speaks for. [Which runs count](../explanation/receipts.md).
- **receipt gate** (`gate/receipts.ts`, `gate/own-run.ts`): Records the Conductor's runs of the check, and runs it only when no receipt matches the tree. Themed name: Prior Incantato.
- **Scout** (`scouts.ts`): OpenCode's `explore` subagent, held to reading.
- **ship guard** (`ship/guard.ts`): The hook that judges each push and PR command before it runs. [How it decides](../explanation/ship-guard.md).
- **trace** (`trace/`): The append-only record of every quest, in `events.jsonl`.
- **tree hash** (`git.ts`): The git tree id of the work tree as it would be committed: untracked files in, ignored files out.

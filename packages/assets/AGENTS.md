# packages/assets

Adds to the root `AGENTS.md`.

## Map

- `prompts/`: the prompts OMH ships. `conductor.md` and `scout.md`, the Scouts' report format, are added after the host's own prompt for their agent (#23). `critic.md` (#20) and `diagnose.md` (#22) are the Critic's two modes, each sent in its session's first message. `diagnose.md` and `planning.md` (#29) are placeholders until their issues land.
- `src/cast.ts`: each role's display name, `<Character> — <Role>`, and colour, keyed by role, never by agent id.
- `src/index.ts`: `PROMPTS` and `CAST`, the package's one entry.

## Writing a prompt

A prompt goes out with every request its agent makes, so each line costs tokens at every step.

- Stay under the line cap its issue sets, and test it.
- Say what to do, in plain sentences. Write no all-caps words such as MUST or NEVER, which current models over-apply. Where a line's purpose is not obvious, add a short reason: the model generalises from it. Say each thing once, and leave out what the host's own instructions already say.
- Leave out any rule that must hold every time (invariants 1 and 2). A prompt explains the work, and code holds the rules: an edge, a guard or a permission.
- Name no persona, and call an agent by its role, such as the Conductor. Where the model must type an agent's id, as the subagent tool takes `explore`, the file holds its role as a placeholder, `{{scout}}`, and code fills in the id from `AGENT`, so the file never spells a host id. Likewise `{{shell}}` stands for the commands a helper's shell runs, filled from `READ_ONLY_SHELL.allow`, and `{{check}}` for the project's check, as OMH finds it when it starts.
- Keep per-quest data out. Code renders it into a notice, a pinned entry or the Critic's checklist, so the file never changes and the prompt cache holds.

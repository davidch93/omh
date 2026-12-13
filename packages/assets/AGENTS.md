# packages/assets

`@omh/assets`: what people and models see, with no logic. It adds to the root `AGENTS.md`.

## Map

- `prompts/`: the prompts OMH ships, each a placeholder until its issue lands: `conductor.md` (#23), `critic.md` (#20), `diagnose.md` (#22) and `planning.md` (#29).
- `src/cast.ts`: each role's display name, `<Character> — <Role>`, and colour, keyed by role, never by agent id.
- `src/index.ts`: `PROMPTS` and `CAST`, the package's one entry.

## Writing a prompt

A prompt goes out with every request its agent makes, so each line costs tokens at every step.

- Stay under the line cap its issue sets, and test it.
- Write plain imperative sentences that say what to do. Say each thing once, and leave out what the host's own instructions already say.
- Leave out any rule that must hold every time (invariants 1 and 2). A prompt explains the work, and code holds the rules: an edge, a guard or a permission.
- Name no persona. Call an agent by its role, such as the Conductor, never by a host id such as `explore`.
- Keep per-quest data out. Code adds it in a notice or a pinned entry, so the prompt never changes and the prompt cache holds.

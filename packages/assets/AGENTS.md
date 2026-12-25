# packages/assets

Adds to the root `AGENTS.md`.

## Map

- `prompts/`: the prompts OMH ships. `conductor.md` and `scout.md`, the Scouts' report format, are added after the host's own prompt for their agent (#23). `critic.md` (#20) goes in the first message of the Critic's session.
- `prompts/commands/`: what each slash command sends as the user's own prompt, one file for each, named for it (#170, #172).
- `src/cast.ts`: each role's character, display name, `<Character> — <Role>`, and colour, keyed by role, never by agent id. `nameOf` names an agent in a sentence, for the user or for a model. No other source file spells a character's name.
- `src/index.ts`: `PROMPTS`, `COMMAND_PROMPTS`, `CAST` and `nameOf`, the package's one entry.

## Writing a prompt

A prompt goes out with every request its agent makes, so each line costs tokens at every step.

- Stay under the line cap its issue sets, and test it.
- Say what to do, in plain sentences. Write no all-caps words such as MUST or NEVER, which current models over-apply. Where a line's purpose is not obvious, add a short reason: the model generalises from it. Say each thing once, and leave out what the host's own instructions already say.
- Leave out any rule that must hold every time (invariants 1 and 2). A prompt explains the work, and code holds the rules: an edge, a guard or a permission.
- Name no persona, and call an agent by its role, such as the Conductor. Where the model must type an agent's id, as the subagent tool takes `explore`, the file holds its role as a placeholder, `{{scout}}`, and code fills in the id from `AGENT`, so the file never spells a host id. Likewise `{{shell}}` stands for the commands a helper's shell runs, filled from `READ_ONLY_SHELL.allow`.
- Keep per-quest data out. Code renders it into a notice or the Critic's checklist, so the file never changes and the prompt cache holds.

## Writing a command's prompt

The rules above hold for one too, but for these:

- **Against the plain sentence first.** Run the sentence that a user would type, and then the prompt, on the same case. A prompt that does no better isn't added, unless it saves typing at a step that nearly every task has.
- **One wording for every model.** A text per model is one more to keep right. Use no vendor's tags, and say nothing about effort or thinking, which is the model's setting.
- **The same order each time**: the goal, how to judge as a short list, what the go-ahead covers and doesn't, then "Done when …" and what to end with.
- **In the user's words**, "me" and "my go-ahead", since the text becomes the quest's `ask`, which the Critic reads as what the user wants.
- **Nothing that a gate holds** (invariant 2). It never says to run the check before a push: OMH does that.
- **No shell block** (`` !`…` ``): in a command file of the user's, the host runs one with no permission asked.
- **At most 20 lines and 300 words.** _(tested)_

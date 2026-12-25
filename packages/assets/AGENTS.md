# packages/assets

Adds to the root `AGENTS.md`. `prompts/` holds what the models read, and `src/cast.ts` each role's character, display name and colour, for the user. No other source file spells a character's name. _(tested)_

| Prompt                     | Reaches the model                                             |
| -------------------------- | ------------------------------------------------------------- |
| `conductor.md`, `scout.md` | after the host's own prompt for that agent, with each request |
| `critic.md`                | at the start of the Critic's session, before the checklist    |
| `commands/<name>.md`       | as the user's own prompt, when they send `/<name>`            |

## Write a prompt

- **Keep it short**: each line costs tokens at every step. The Conductor's prompt has at most 60 lines, the Critic's fewer than 80, and a command's 20 lines and 300 words. _(tested)_ A new prompt gets a cap and a test too.
- **Say what to do, in plain sentences**, each thing once, with a short reason where the purpose is not obvious: the model generalises from it. Write no all-caps words such as MUST or NEVER, which current models over-apply. Leave out what the host's own instructions already say.
- **Leave out any rule that must hold every time** (invariants 1 and 2). A prompt explains the work, and code holds the rules: an edge, a guard or a permission.
- **Call an agent by its role**, such as the Conductor. Where the model must type an agent's id, write a placeholder, `{{scout}}`, which code fills in from `AGENT`. Likewise `{{shell}}` stands for the commands a helper's shell runs.
- **Keep per-quest data out.** Code renders it into a notice or the Critic's checklist, so the file never changes and the prompt cache holds.
- **Try a new wording against the old one**, on the same cases. For the Critic these are changes with a known defect, and one with none: `bun run critic-brief` prints what it gets. Two runs a side often differ by chance, so repeat a case that differs before you believe it. A sentence that tells it to leave something out can stop it from looking there.

## Write a command's prompt

The rules above hold here too, with these:

- **Try it against the plain sentence** that a user would type. A prompt that does no better isn't added, unless it saves typing at a step that nearly every task has.
- **One wording for every model.** Use no vendor's tags, and say nothing about effort or thinking, which is the model's setting.
- **The same order each time**: the goal, how to judge as a short list, what the go-ahead covers and doesn't, then "Done when …" and what to end with.
- **In the user's words**, "me" and "my go-ahead", since the text becomes the quest's `ask`, which the Critic reads as what the user wants.
- **Nothing that a gate holds** (invariant 2). It never says to run the check before a push: OMH does that.
- **No shell block** (`` !`…` ``): in a command file of the user's, the host runs one with no permission asked. _(tested)_

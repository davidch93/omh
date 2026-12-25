# Host facts

What OpenCode does that OMH relies on, measured on real releases. Read it before you change `packages/opencode2`: OpenCode's docs don't say most of it, and several of the hooks are experimental.

**The [host check](../how-to/check-an-opencode-release.md) is the proof, and this page is the summary.** The last line of each section names the files in `packages/opencode2/host-check/checks/` that cover its subject. Not every fact has a check: before your code relies on one, look for its check, and add it if it is missing. When a fact here and a check differ, trust the check, and fix this page. A fact that names a release differs within the range that OMH supports.

## Tool calls

The hooks are `execute.before` and `execute.after`. The host waits for the first before the tool runs.

- **A throw in `execute.before` refuses that one call.** The model reads the message word for word, and the session goes on.
- **Some calls get no `execute.after`**: one that a hook refused, and one whose permission the user rejected, which also ends the run. A call that a rule denies gets one, with an error.
- **The hook can wait as long as it needs**, also for the user's answer. A shell call held past its own timeout still runs.
- **An interrupt never reaches the hook.** It gets no signal and runs on, and a form that it opened stays open. So the adapter aborts its own signal on `session.execution.interrupted`.
- **The hook can change the call**, such as its command or its timeout. The model doesn't see that.
- **A call's `id` is the model provider's**, and can repeat in a session. Together with `messageID` it is unique.
- **Calls with one `messageID` are one step.** The host starts them together, and starts the next step once each has ended or moved to the background.

_Host check: `calls.ts`, `questions.ts`_

## Shell runs

| The run                                    | Exit code in `execute.after`                   |
| ------------------------------------------ | ---------------------------------------------- |
| ends by itself                             | its own, with the output and `wallTimeSeconds` |
| outlives its timeout, 2 minutes by default | none: it moves to the background               |
| has `background: true`                     | none, at once                                  |
| is ended by a signal or an interrupt       | none                                           |

- **OpenCode 2.6 moves any run to the background after 10 minutes**, however high its timeout is.
- **The end of a run in the background reaches no hook.** It comes as a message in the session, which wakes the agent.
- **A pipe reports its last command's exit code**, and nothing in the payload marks it. With `set -o pipefail` before the line, it reports the first failure.
- **The host runs the user's `SHELL` with `-c`**, not as a login shell. It replaces fish and nu with its own default.
- **Each call is a new process.** No working directory carries over. `workdir` arrives as the model typed it, relative to the session's directory at that time.
- **A long output is cut in the middle**, so its end is intact.

_Host check: `calls.ts`, `own-run.ts`_

### A shell command's environment

The host builds it in three steps:

1. **The session's own environment, or else the server's.** The TUI and `opencode run` give each session the environment of the terminal they run in.
2. **What the host's shell sets on every command.** Up to 2.6.3, that is `TERM=xterm-256color` and `OPENCODE_TERMINAL=1`. From 2.6.4, it is a terminal with no colour, pager, editor or prompt, such as `TERM=dumb`, `NO_COLOR=1`, `PAGER=cat` and `GIT_EDITOR=false`. `shell-env.ts` has the whole list.
3. **What the shell tool adds**: `AGENT=1`, `OPENCODE=1`, `AI_AGENT` and the session's id.

The `shell` `create.before` hook sees the first two, with no session id. So the adapter matches the call to its session by the command line.

_Host check: `own-run.ts`_

## Tools

- **Edits come from `edit` and `write`, or from `patch`** for a model that the host reads as GPT. A call to `bash` is repaired to `shell` before the hook runs. `vocabulary.ts` has the whole map.
- **A Code Mode script (`execute`) can call tools**, and since 2.6.0 also `shell`, `edit` and `write`. Each such call reaches both hooks under its own name.
- **An automation runs its shell command later with no hook.** Only the call that creates it is seen, so that is where OMH refuses it.

_Host check: `scripts.ts`_

## Stops

The hook is `experimental.idle`. It fires after each step that ends on a reply, before the run completes.

- **No stop follows an interrupt or a failed run.** A Scout's session has stops of its own, with a `parentID`.
- **The host waits for the hook, with no time limit.** Whatever arrives meanwhile is delivered once it returns, and continues the same run. Within a run, a session has one stop at a time.
- **After an interrupt, the hook runs on**, and the next run's stop can overlap it.
- **A throw fails the user's run.**
- **`background` lists each job that still runs.** A shell comes with its command as the host runs it, but not its folder. A job of a Scout's is listed at its parent's stop too.
- **A question in plain text stops like finished work.** The `question` tool holds the run open instead, so it is never pending at a stop.
- **An empty reply** ends the run in a stop up to 2.6.4. From 2.6.5, the host sends the model a nudge instead, which fires no `prompt` hook.
- **The goal plugin's own hook runs before OMH's**, so OMH reads its verdict on the same stop.

_Host check: `stops.ts`, `moves.ts`_

## Notices

OMH posts one with `session.synthetic`.

- **The user sees only its `description`**, as one line and at once. The model reads only its `text`, as a user message. With no `description`, the user sees nothing.
- **Posted during a stop, it continues the run**, also with `resume: false`. Posted after the run, it starts a new one. With `resume: false`, it then waits for the next prompt.
- **`opencode run` waits for the session's inbox to empty.** A notice posted right as the run ends keeps it waiting: for good up to 2.6.6, and for 2 seconds from 2.6.7. So the adapter posts a quiet notice one second after the end.

_Host check: `stops.ts`_

## Questions

OMH asks with `session.form.create`.

- **The TUI drops a plugin's form in a session that is already open**, because the event has no location. The package's TUI part (`tui.ts`) has it read the forms again. A fix is merged in OpenCode, after 2.6.7.
- **`opencode run` closes the form and exits 1.**
- **An agent's question** gives the hook its options and the user's answer. One that the user dismisses ends the run, and no hook hears of it.

_Host check: `questions.ts`_

## Prompts and agents

- **The `prompt` hook names no agent.** `session.get` gives the one that the prompt is for, since a client switches agents before it prompts.
- **An agent is known by its id.** The TUI's prompt box and picker show the id, and its search finds no display name. A display name shows only on the line where a subagent's report lands.
- **`hidden` on a subagent only takes it off the list**: another agent can still start it by name. A hidden primary agent can't be started as a subagent, which is how OMH registers the Critic.
- **A plugin's prompt for an agent comes after the host's own**, which stays.
- **The plan agent writes plan files in `~/.opencode/plan/`**, outside every work tree, and only when the user asks.

_Host check: `agents.ts`, `slash-commands.ts`_

## Permissions

- **Rules come from the agent, then the project, then the session, and the last match wins.** So a project's rule beats an agent's. OMH applies its own rules again in the `permission.evaluate` hook.
- **The host checks each command of a line on its own**, so a chain or a subshell can't hide one. But a redirect and a flag stay inside their command: `cat a > b` matches `cat *`.
- **It passes over a variable set before a command**, which can make an allowed command run any program. It doesn't ask about a path outside the project that a shell command names.
- **No permission tells a background run apart.** Only the tool hook sees that argument.
- **A tool that every rule denies isn't offered to the model.**

_Host check: `helpers.ts`, `scouts.ts`, `own-run.ts`_

## Helper sessions

- **A child session posts its last message into its parent at each stop, and wakes it.** One created without a `parentID` reaches the parent in no way, so that is how OMH starts the Critic.
- **A tool has one schema for all sessions.** OMH registers `submit` once, and the `context` hook shows it to a helper's session alone, with that helper's schema.
- **Removing a session kills the jobs it left.** An interrupt or an archive doesn't.
- **An unknown model fails the run at once**, and an unreachable one after many retries.

_Host check: `helpers.ts`, `subagents.ts`_

## Usage

- **`session.usage.updated` follows each model request**, also the host's own for a title. It holds the session's running totals.
- **The token counts don't overlap**: input, output, reasoning, cache read and cache write. A model with no configured price reports a cost of 0.
- **An interrupted request never reports.**

_Host check: `usage.ts`_

## Plugins

- **OpenCode loads a plugin once for each folder**, and runs `setup` again on a reload.
- **A plugin spec is an npm name, a git spec or a directory.** A path to a file is dropped with only a warning in the log.
- **OpenCode builds nothing when it installs a git spec**, and can't install a package with `workspaces`.
- **A repo's own config wins over the user's**, unless `OPENCODE_DISABLE_PROJECT_CONFIG` is set.

_Host check: `setup.ts`_

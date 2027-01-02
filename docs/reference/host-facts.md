# Host facts

What OpenCode does that OMH relies on, measured on real releases. Read it before you change `packages/opencode2`: OpenCode's docs don't say most of it, and the hook for a stop is experimental.

**The [host check](../how-to/check-an-opencode-release.md) is the proof, and this page is the summary.** The last line of each section names the files in `packages/opencode2/host-check/checks/` that cover its subject. Not every fact has a check: before your code relies on one, look for its check, and add it if it is missing. When a fact here and a check differ, trust the check, and fix this page. A fact that names a release differs within the range that OMH supports.

## Tool calls

The hooks are `execute.before` and `execute.after`. The host waits for the first before the tool runs.

- **A throw in `execute.before` refuses that one call.** The model reads the message word for word, and the session goes on.
- **Some calls get no `execute.after`**: one that a hook refused, and one whose permission or question the user turned down. That last one ends the run, and the calls beside it get none either. A call that a rule denies gets one, with an error.
- **A call to a tool that the host didn't offer still reaches `execute.before`**, with no `info`.
- **The hook can wait as long as it needs**, also for the user's answer. A shell call held past its own timeout still runs.
- **An interrupt never reaches the hook.** It gets no signal and runs on, and a form or a permission request that it opened stays open. So the adapter aborts its own signal on `session.execution.interrupted`.
- **The hook can change the call**, such as its command or its timeout. The model doesn't see that.
- **A call's `id` is the model provider's**, and can repeat in a session. Together with `messageID` it is unique.
- **Calls with one `messageID` are one step.** The host starts them together, and starts the next step once each has ended or moved to the background.

_Host check: `calls.ts`, `questions.ts`_

## Shell runs

| The run                                      | Exit code in `execute.after`                   |
| -------------------------------------------- | ---------------------------------------------- |
| ends by itself                               | its own, with the output and `wallTimeSeconds` |
| outlives its timeout, 2 minutes by default   | none: it moves to the background               |
| has `background: true` or `persistent: true` | none, at once                                  |
| is ended by a signal or an interrupt         | none                                           |

- **From 2.6, OpenCode moves any run to the background after 10 minutes**, however high its timeout is.
- **In a Code Mode script, a command past its timeout is ended**, and never moves to the background.
- **From 2.7.0, `persistent: true` leaves a server running for the user**, with no timeout. An older release passes over the argument, and runs the line in the foreground.
- **The end of a run in the background reaches no hook.** It comes as a message in the session, which wakes the agent.
- **A pipe reports its last command's exit code**, and nothing in the payload marks it. With `set -o pipefail` before the line, a failure anywhere in the pipe shows.
- **The host runs the user's `SHELL` with `-c`**, not as a login shell. It replaces fish and nu with its own default.
- **Each call is a new process.** No working directory carries over. `workdir` arrives as the model typed it, relative to the session's directory at that time.
- **A long output is cut in the middle**, so its end is intact.

_Host check: `calls.ts`, `stops.ts`_

### A shell command's environment

The host builds it in three steps:

1. **The session's own environment, or else the server's.** The TUI and `opencode run` give each session that they open the environment of their terminal. A Scout's session gets the server's.
2. **What the host's shell sets on every command.** Up to 2.6.3, that is `TERM=xterm-256color` and `OPENCODE_TERMINAL=1`. From 2.6.4, it is a terminal with no colour, pager, editor or prompt, such as `TERM=dumb`, `NO_COLOR=1`, `PAGER=cat` and `GIT_EDITOR=false`. `shell-env.ts` has the whole list.
3. **What the shell tool adds**: `AGENT=1`, `OPENCODE=1`, `AI_AGENT` and the session's id.

The `shell` `create.before` hook sees the first two, with no session id. So the adapter matches the call to its session by the command line.

_Host check: `own-run.ts`_

## Tools

- **Edits come from `edit` and `write`, or from `patch`** for a model that the host reads as GPT. A call to `bash` is repaired to `shell` before the hook runs. `vocabulary.ts` has the whole map.
- **A Code Mode script (`execute`) can call tools.** From 2.6.0, that includes the plain ones, such as `shell`, `edit` and `subagent`. Each such call reaches both hooks under its own name.
- **From 2.6.0, by default, a script can start or prompt a session on any agent.** Up to 2.6, no permission check sees that call, nor `execute` itself. The tool hook always does, so OMH judges them there.
- **From 2.7.0, a script can also ask OpenCode's own API**, as in `fetch("opencode:///api/session")`. That can start or prompt a session, switch its agent, answer a question that is open in it, make an automation, or set a project's setup script, which OpenCode runs in each new worktree with no hook. It reaches no tool hook, only the check of the `opencode_api` permission, whose resource is the method and the path. So the adapter takes such a request to `onToolBefore` from there.
- **A script can make only the requests that `skill://opencode/api.md` lists.** None of them takes a shell command, opens a terminal or changes the config, and OMH leans on that. Two can run what is already set up: a new worktree runs the project's setup script, and a slash command the shell lines in its template. OMH refuses the second, as a change to a session.
- **From 2.7.0, there is no `webfetch` tool, and a script's `fetch` opens web pages.** So OpenCode lets `explore` run scripts by default. That `fetch` can also send, as with `POST`. The `webfetch` permission still holds it, but its resource is the address alone, and only the check's metadata names the method.
- **An automation runs its shell command later with no hook.** Only the call that creates it is seen, so that is where OMH refuses it.

_Host check: `scripts.ts`, `scouts.ts`_

## Stops

The hook is `experimental.idle`. It fires after each step that ends on a reply, before the run completes, unless a prompt already waits in the inbox: the run then goes on with that.

- **The hook gets only the session's id and `background`.** `session.get` gives the agent and the parent, since a Scout's session has stops too.
- **No stop follows an interrupt or a failed run.**
- **The host waits for the hook, with no time limit.** Whatever arrives meanwhile is delivered once it returns, and continues the same run. Within a run, a session has one stop at a time.
- **A prompt sent during a stop reaches the `prompt` hook at once**, but the inbox only after every plugin's hook has returned. `session.inbox.enqueued` tells when, with the prompt's `messageID` as its `inboxID`. A client can choose that id and send the prompt again under it, and the hook then fires again. A stop that ends in between goes on without the prompt if a notice was posted, so the adapter holds the stop until then, for 2 seconds at most.
- **After an interrupt, the hook runs on**, and the next run's stop can overlap it.
- **A throw fails the user's run.**
- **`background` lists each job that still runs.** A shell comes with its command as the host runs it, but not its folder. A job of a Scout's is listed at its parent's stop too.
- **A subagent that leaves a shell running** reports at once up to 2.6, and again when the shell ends. From 2.7.0, it reports only when the shell has ended, but doesn't wait for one with `persistent: true`. The list doesn't mark such a shell.
- **A question in plain text stops like finished work.** The `question` tool holds the run open instead, so it is never pending at a stop.
- **An empty reply** ends the run in a stop up to 2.6.4. From 2.6.5, the host sends the model a nudge instead, which fires no `prompt` hook. After two nudges it fails the run, with no stop.
- **The goal plugin's own hook runs before OMH's**, so OMH reads its verdict on the same stop.

_Host check: `stops.ts`, `moves.ts`, `subagents.ts`_

## Notices

OMH posts one with `session.synthetic`.

- **The user sees only its `description`**, as one line and at once. The model reads only its `text`, as a user message. With no `description`, the user sees nothing.
- **Posted during a stop, it continues the run**, also with `resume: false`. Posted after the run, it starts a new one. With `resume: false`, it then waits for the next prompt.
- **Posted from the `prompt` hook, it comes before that prompt**, and starts a run at once. When another plugin's hook holds the prompt up, the model answers the notice alone. With `resume: false`, both reach the model in one request, and the user sees the notice above the prompt. A run that is still on takes the notice at its next step, so it answers that first when the client queues the prompt behind the run.
- **`opencode run` waits for the session's inbox to empty.** A notice posted right as the run ends keeps it waiting: for good up to 2.6.6, and for 2 seconds from 2.6.7. So the adapter posts a quiet notice one second after the end.

_Host check: `stops.ts`, `calls.ts`, `release.ts`_

## Questions

OMH asks with `session.form.create`.

- **Up to 2.6.7, the TUI drops a plugin's form in a session that is already open**, because the event has no location. So the package has a TUI part (`tui.ts`), which has it read the forms again.
- **`opencode run` closes OMH's form and exits 1.** An agent's own question comes back there with no answer, and the run goes on.
- **An agent's question** gives the hook its options and the user's answer. One that the user dismisses ends the run, and no hook hears of it.

_Host check: `questions.ts`_

## Prompts and agents

- **The `prompt` hook names no agent.** `session.get` gives the one that the client chose. A session where nobody chose has none, and runs the host's default, which `agent.list` puts first.
- **`opencode --prompt` can start on `build`, whatever the default is**, on every release that OMH supports. In a folder that the server hasn't loaded since it started, the TUI creates the session before the plugins have registered their agents ([OpenCode's issue](https://github.com/anomalyco/opencode/issues/63192)). `opencode run` and `opencode debug agents` wait for the plugins. No host check covers this, since the race can go either way.
- **An agent is known by its id.** The TUI's prompt box and picker show the id, and its search finds no display name. The user sees a display name only on the line where a subagent's report lands.
- **The host puts the display name in front of an agent's text instructions.** A model would then take the persona for its role, so the adapter writes that frame itself, with the id.
- **`hidden` on a subagent only takes it off the list**: another agent can still start it by name. A hidden primary agent can't be started as a subagent, which is how OMH registers the Critic.
- **An agent's `instructions` come after the host's own prompt, and its `system` replaces that prompt.** So OMH sets only `instructions`.
- **The plan agent writes plan files in `~/.opencode/plan/`**, outside every work tree, and only when the user asks.

_Host check: `agents.ts`, `subagents.ts`_

## Slash commands

- **A project's own command runs in place of a plugin's** with the same name.
- **A reload lists each command once**, and once the plugin stops, none of its commands is left.
- **A command that throws** shows its message to the user who sent it, and the session goes on.

_Host check: `slash-commands.ts`_

## Permissions

- **Rules come from the agent, then the config, then the session, and the last match wins.** "The agent" is what OpenCode or a plugin sets on it. In the config, `agents.<id>` comes after the top level. So a project's rule beats an agent's, and a Scout's session copies its parent's. OMH applies its own rules again in the `permission.evaluate` hook.
- **The host checks each command of a line on its own**, so a chain or a subshell can't hide one. But a redirect and a flag stay inside their command: `cat a > b` matches `cat *`.
- **It passes over an `export` in the line**, which can make the next, allowed command run any program. It reads a command as typed, so `find -ex''ec` gets past a deny of `-exec`. It doesn't ask about a path outside the project that a shell command names, except the folder of a `cd` and the call's `workdir`.
- **No permission tells a background run apart.** Only the tool hook sees that argument.
- **A tool that every rule denies isn't offered to the model.**

_Host check: `agents.ts`, `helpers.ts`, `scouts.ts`, `own-run.ts`_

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
- **A session's last report can follow its end.** At a helper's `submit`, its `cost` doesn't have that request yet. The report comes a moment later, while the session is being removed.
- **The TUI's `$` is the session's own `cost` and that of the sessions linked to it by `parentID`.** So a Scout is in it, and the Critic isn't: its session has no `parentID`, and a removed session counts nowhere, in `opencode stats` neither. So the adapter adds up what the Critic spends in the metadata of the parent's session.

_Host check: `usage.ts`, `spent.ts`_

## A session's metadata

- **`session.update` replaces it whole**, so whoever writes a part of it reads it first and writes all of it back.
- **The TUI has it at once**, and again after a restart of the TUI or the server.
- **It reaches no model, and a write starts no run.**
- **A fork copies it**, while the fork's own `cost` starts at 0.

_Host check: `spent.ts`_

## The terminal UI

It loads a plugin package's `./tui` entry, and the server loads the main one.

- **A plugin draws in slots.** OMH adds to `sidebar.content`, which OpenCode hides at 120 columns or fewer, and to `prompt.footer`. An empty element there still takes up room.
- **It draws with `@opentui/solid`, and the TUI hands out its own only to a plugin below a `node_modules` folder**, as an installed package is. From a checkout the import fails. With a copy of the library beside the checkout it succeeds, and nothing shows.

_Host check: `spent.ts`, `questions.ts`_

## Plugins

- **OpenCode loads a plugin once for each folder**, and runs `setup` again on a reload.
- **A session can move to another folder**, and its hooks then reach the plugin's instance there. Events are the server's, so each instance gets those of every session and has to filter them.
- **A plugin spec is an npm name, a git spec or a directory.** A path to a file is dropped with only a warning in the log.
- **OpenCode builds nothing when it installs a git spec.** A package with `workspaces`, or with a build or install script, can fail to install.
- **A repo's own config wins over the user's**, unless `OPENCODE_DISABLE_PROJECT_CONFIG` is set. Only its `policies` don't: there the user's global config wins, as [OpenCode's docs](https://opencode.ai/docs/policies#precedence) promise. No host check covers that, since no code of OMH's relies on it.

_Host check: `setup.ts`, `moves.ts`_

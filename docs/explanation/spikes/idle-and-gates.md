# Spike: idle edge, synthetic continuation and human gates

This page records what spike #6 measured on OpenCode 2.5.1 on 2026-12-13, and what OMH does with it. The `idle` event is where OMH decides that the Conductor's work is ready to verify. So the spike asks four things. When does the host report a stop? What does the stop say about work still pending? How does OMH speak to the agent from there? How do a gate and a plan approval reach the user? Ten answers are go, one of them with a gap that #29 closes. The other, a question asked in plain text, is a no-go whose fallback the design already holds. [What OMH does at a stop](#what-omh-does-at-a-stop) puts the answers together, and the [architecture](../architecture.md) explains the edges they feed.

## Verdict

| Question                                   | Answer                                                                                                                                                                                                                                                                                  | Verdict                |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1. When `experimental.idle` fires          | After each step that ends on a reply, before the run completes. Input delivered at the stop, such as OMH's notice, continues the run to another stop. Not after a tool step, an interrupt or a failure. A Scout's session fires it too.                                                 | go, port change        |
| 2. Background jobs at a stop               | The payload lists the session's jobs and its Scouts' jobs. Each one's end wakes the session again, a Scout's job through the Scout's next report. But a shell may be a server, which never ends, so only the reports count as pending, and a run of the check (#164).                   | go, port change        |
| 3. A notice posted from the idle hook      | It continues the same run, as a user message that the agent reads verbatim. The user sees only the synthetic's `description`, as one line, at once, and nothing at all without one.                                                                                                     | go, port change        |
| 4. A notice posted later, and a long await | Posted after the hook returns, a notice starts a new run, so it is not lost. The hook held 200 s with no timeout. An interrupt ends the run but not the hook, and a notice posted after it restarts the agent, on top of the user's next prompt. So an interrupt drops the stop's work. | go: await, port change |
| 5. Whether a question is pending           | `session.form.list` lists the question tool's form and any plugin's form. The question tool holds the run open, so it is never pending at a stop.                                                                                                                                       | go                     |
| 6. A question asked in plain text          | Its stop looks exactly like finished work.                                                                                                                                                                                                                                              | no-go, fallback (#23)  |
| 7. `/goal`                                 | The goal plugin's `get` RPC returns the objective and its status. The goal's idle hook runs before OMH's, and a notice OMH posts then follows the goal's continuation in the same request.                                                                                              | go                     |
| 8. Human gates                             | A `session.form` returns a typed answer, and the idle hook can await it. An interrupt leaves the form open until it is cancelled.                                                                                                                                                       | go, port change        |
| 9. A prompt's agent, the plan file's path  | The `prompt` hook carries no agent, but `session.get` returns the one the client selected just before. The plan agent's write call carries its agent and its path.                                                                                                                      | go, port change        |
| 10. Where the plan file sits               | In `~/.opencode/plan/`, outside every work tree and shared by every project. The plan agent writes one only when the user asks.                                                                                                                                                         | go, gap (#29)          |
| 11. A second stop while verification runs  | Within a run, one session's idle hooks run one at a time. Input that arrives meanwhile waits, and the next stop comes after the hook returns. After an interrupt, the next run's hook can overlap the interrupted one's. Different sessions' hooks overlap.                             | go, port change        |

## How it was measured

- **Host**: as in [spike #5](tool-hooks.md#how-it-was-measured). OpenCode 2.5.1 from the Homebrew `opencode-v2` formula, on macOS with an Apple M1 Pro, Bun 1.4.5 and git 2.56.1.
- **A private server**: each scenario started `opencode serve --hostname 127.0.0.1 --port 0`. Its `HOME` sat in a temp root with its data, state, cache and config homes, because the plan agent writes under `HOME`. `OPENCODE_SERVER_PASSWORD` locked the server. A driver script reached it through `@opencode/client`, with Basic auth for the user `opencode`. The driver created sessions, sent prompts, switched agents, answered or cancelled forms and interrupted runs.
- **A stub model**: the OpenAI-compatible stub from #5. Each scripted reply could match on the request's text, so the goal plugin's judge and a Scout's session each got their own reply.
- **A probe plugin**: it logged the payloads of the `prompt`, `experimental.idle` and tool hooks, and the agent and parent that `session.get` returned at that moment. It also logged every session event, with timestamps. At each stop of a top-level session it ran the next step of a behaviour file: sleep, read the forms or the goal, open a form and await it, post a synthetic during or after the hook, or throw.
- **The TUI**: `opencode --server <url> --session <id>` ran in a pseudo-terminal at 110 × 36 characters. Its screen was captured while the hook waited and after it posted.
- **Scenarios**: 30, with three TUI captures. Among them: a shell that never ends, a command moved to the background by its timeout, a prompt sent right after an interrupt, a status notice posted before the hook waits, with and without an interrupt and `resume: false`, and the Conductor ticking a plan file outside the work tree. For the status notices, the probe posted a synthetic, then slept.

Timelines below are in milliseconds from the scenario's start. The spike code is not committed. These are the parts the evidence rests on:

```ts
// probe/index.ts, condensed
export default {
  id: "omh-spike6-probe",
  async setup(ctx) {
    const goal = ctx.rpc({
      id: "opencode.goal",
      methods: {
        get: {
          input: {
            type: "object",
            properties: { sessionID: { type: "string" } },
            required: ["sessionID"],
          },
          output: {},
        },
      },
      events: {},
    });
    await ctx.session.hook("prompt", async (p) => {
      const s = await ctx.session.get({ sessionID: p.sessionID });
      note({ hook: "prompt", keys: Object.keys(p), agent: s.agent, parentID: s.parentID });
    });
    await ctx.session.hook("experimental.idle", async (p) => {
      const s = await ctx.session.get({ sessionID: p.sessionID });
      note({ hook: "idle.enter", background: p.background, agent: s.agent, parentID: s.parentID });
      if (s.parentID) return;
      const step = nextStep(); // read from behavior.json
      if (step.sleepMs) await sleep(step.sleepMs);
      if (step.forms) note({ forms: await ctx.session.form.list({ sessionID: p.sessionID }) });
      if (step.goal) note({ goal: await goal.get({ sessionID: p.sessionID }) });
      if (step.form) {
        const form = await ctx.session.form.create({
          sessionID: p.sessionID,
          title: step.form.title,
          metadata: { kind: "omh" },
          fields: [
            {
              key: "next",
              type: "string",
              title: "Next?",
              options: [
                { value: "continue", label: "Continue" },
                { value: "stop", label: "Stop" },
              ],
            },
          ],
        });
        // poll ctx.session.form.get every 100 ms until state.status is not "pending"
      }
      const post = () =>
        ctx.session.synthetic({
          sessionID: p.sessionID,
          text: step.synthetic.text,
          description: "OMH probe notice",
          metadata: { source: "omh" },
        });
      if (step.synthetic?.at === "during") await post();
      if (step.synthetic?.at === "after") setTimeout(post, step.synthetic.afterMs);
      if (step.throw) throw new Error(step.throw);
    });
    // ctx.tool.hook("execute.before" | "execute.after") and ctx.event.subscribe() log the rest
  },
};
```

## 1. When `experimental.idle` fires

The host calls a run an execution. It starts when the session's inbox delivers input, and it ends `succeeded`, `failed` or `interrupted`. The idle hook fires inside the run, after a step that ends on a reply with no tool call. Input delivered at that point continues the run to another stop (sections 3 and 11). Otherwise the run completes once every plugin's handler has returned. A run with two shell calls fires it once, after the reply:

```text
   365  session.execution.started
   793  tool.before   shell "echo one"
   991  tool.after    shell, exit 0
  1035  tool.before   shell "echo two"
  1044  tool.after    shell, exit 0
  1081  session.text.ended   "Ran both."
  1095  idle          {"sessionID":"ses_…","background":[]}
  1098  session.execution.succeeded
```

The payload holds only `sessionID` and `background`. `session.get` gives the rest at that moment: the session's agent and its `parentID`.

- **An interrupt** ends the run with no stop. When the user dismissed the agent's question, the run ended `interrupted` with reason `user`, and the hook never fired.
- **A failure** ends it with no stop either, as the SDK documents. A throw inside the idle hook itself turns the run `failed` (section 4).
- **A Scout's session** fires its own stops, with `parentID` set and agent `explore`. Its first message also fires the `prompt` hook: "You are a subagent spawned by another session.", then the task.
- **A wake**, such as a background job's report, starts a new run, which ends in a stop of its own.
- **An empty reply** (measured later, on 2.5.1 to 2.6.6, 2026-12-21, #108): up to 2.6.4 the run stops on it, and the stop's last reply is `""`. From 2.6.5 (anomalyco/opencode#73539) the host sends the model a nudge as a user message instead, and the run stops on the next reply that shows something. The nudge doesn't fire the `prompt` hook. After a third empty reply in a row the run fails, with no stop.

## 2. Background jobs at a stop

`background` lists every job still running, with its kind:

```json
{ "kind": "subagent", "sessionID": "ses_parent", "childSessionID": "ses_scout", "agent": "Explore", "description": "probe scout" }
{ "kind": "shell", "sessionID": "ses_parent", "shellID": "sh_…", "command": "sleep 3; echo bg-done" }
```

When a job ends, the host posts its result into the session that owns it as a synthetic message, `<background-result kind="shell" … state="completed">`. That wakes the session into a new run, whose stop lists none. A Scout's report arrives the same way and wakes the Conductor.

A Scout that leaves its own shell running shows how a descendant's job counts:

```text
   900  idle (Conductor)   background: subagent ses_scout
  1163  idle (Scout)       background: shell "sleep 4; echo child-bg", owned by ses_scout
  1168  Conductor woken:   <background-result kind="subagent" … state="running">
                           "Background work still running: - shell (sh_…): sleep 4; echo child-bg"
  1205  idle (Conductor)   background: shell owned by ses_scout
  5147  Scout woken by its shell's result
  5203  idle (Scout)       background: []
  5206  Conductor woken:   <background-result kind="subagent" … state="completed">
  5244  idle (Conductor)   background: []
```

The shell's end woke the Scout, not the Conductor. But the Scout's first report said `state="running"`, and its next report woke the Conductor once the shell had finished. So a descendant's job is pending work too. A Conductor that counted only its own jobs would leave `build` at 1205, before reading what the Scout found at 5206, which is the hazard the architecture's pending guard exists for. The SDK calls a descendant's job "listed for information only", meaning that its end wakes the descendant. It still counts here, because the descendant's next report is what wakes the Conductor.

A shell the session itself leaves running is different: nothing says it will end. A background `sleep 40`, standing in for a dev server, was listed at both stops of its session, and woke nothing while it ran:

```text
  1019  idle   background: shell "sleep 40", owned by the session
        the user prompts again
  3183  idle   background: shell "sleep 40", owned by the session
```

A foreground command that outlives its timeout looks the same. The host moved `sleep 3; echo long-done`, run with a 1 s timeout, to the background, and the agent read "Command moved to the background". The stop listed it as a plain shell, with nothing to tell it from a server. When it ended, its output woke the session as a `<background-result kind="shell">`.

So `Idle.background` now holds two counts. `reports` counts the jobs whose end brings the session a report it has not read: its Scouts and other subagents, a job one of them left running, and its own jobs other than shells. `shells` counts the shells it left running. Only reports are pending work. A guard that also waited for shells would hold `build` for the rest of the quest once the Conductor started a server, so OMH would never verify. Not waiting costs at most an early verification. A shell that ends later wakes the Conductor into another stop, which the graph handles like any other.

The Conductor's own run of the check can still end up there, by ctrl+b, `background: true` or past the longer timeout that #16 gives it, and OMH's run then went beside it (#164). Each shell in the payload has its `command`, on 2.5.1, 2.6.1 and 2.6.7: the line as the host runs it, with a hook's changes. So `shells` now holds those lines, and a stop waits for one that runs the check.

## 3. A notice posted from the idle hook

A synthetic posted while the hook runs is delivered in the same run, as soon as the hook returns. The agent reads its `text` verbatim, as a user message. The run then stops again, and the hook fires once more:

```text
   362  session.execution.started
   454  session.text.ended   "Done."
   469  idle, which posts the notice
   482  session.inbox.delivered   synthetic, steer
   499  session.text.ended   "Fixing what the notice reports."
   513  idle
   515  session.execution.succeeded
```

```text
request 2:  user: make the change
            assistant: Done.
            user: OMH-NOTICE: the check failed on this tree.
```

The TUI shows the notice as one line, the synthetic's `description`. The model never receives the description. With no description, the notice does not show at all, and the user sees only the agent carry on:

```text
with a description:
   Done: I made the change.
   Build · stub-model · 96ms · 1250.0 tok/s
   ◈ OMH probe notice
   Fixing the failing test the notice reports.
   Build · stub-model · 6.2s · 1428.6 tok/s

without one:
   Done: I made the change.
   Build · stub-model · 96ms · 1666.7 tok/s
   Fixing the failing test the notice reports.
   Build · stub-model · 1.2s · 2000.0 tok/s
```

The label shows the moment the notice is posted, even while the hook still waits. A probe that posted a status notice, then slept 9 s before posting the result, showed this under the busy bar 4 s into the wait:

```text
   Done: I made the change.
   Build · stub-model · 97ms · 1666.7 tok/s
   ◈ OMH ▸ verifying 1a2b3c4: check ∥ Critic
```

Both notices then reached the agent in one request, in the order posted:

```text
request 2:  user: make the change
            assistant: Done: I made the change.
            user: OMH-STATUS: verifying tree 1a2b3c4.
            user: OMH-NOTICE: the check failed on this tree. Fix the failing test.
```

So `postNotice` now takes a `Notice`: a one-line `label` for the user, and the `text` the agent reads. And a wait of minutes need not look like a hung agent, because OMH can post a status notice before it waits. Its text reaches the agent too, so it states a fact that stays true, such as the tree OMH started verifying.

## 4. A notice posted later, and a long await

**After the hook returns**, a synthetic is not lost. It wakes the session into a new run, which the user sees as the agent starting again. Posted with `resume: false`, it waits in the inbox. The next prompt then delivers it in the same request, ahead of the prompt.

**A long await** is fine. A hook that slept 200 s, then posted, held the run open the whole time, and the notice continued the same run. The host's plugin hooks run with no timer and no signal. Five seconds in, `session.active()` reported `{"ses_…":{"type":"running"}}`, and the TUI showed its busy bar with `esc interrupt`:

```text
   904  idle, which sleeps 200,000 ms
200929  synthetic posted
200930  idle returns, held 200,026 ms
200959  session.inbox.delivered
200982  session.text.ended   "Read the notice posted after the long wait."
201000  session.execution.succeeded
```

**An interrupt** ends the run at once, but the hook is never told and keeps running. A notice it posts afterwards starts a new run, so the agent goes back to work after the user stopped it:

```text
   816  idle, which sleeps 5,000 ms
  2327  the driver interrupts
  2355  session.execution.interrupted   reason "user"
  5839  synthetic posted, idle returns
  5871  session.execution.started
  5890  session.text.ended   "Acting on a notice after the user interrupted."
```

With `resume: false`, that notice instead waits for the next prompt, and still reaches the agent ahead of it, as a stale result.

A user who interrupts usually changes course at once. A prompt sent 300 ms after the interrupt started a new run while the first hook still slept. That run stopped, and its idle hook ran and returned inside the first hook's wait. The first hook's notice then started a third run, on top of the user's new direction:

```text
   751  idle 1, which sleeps 6,000 ms
  2320  session.execution.interrupted   reason "user"
  2628  prompt "USER-NEXT: do X instead", run 2 starts
  2680  session.text.ended   "Doing X instead."
  2694  idle 2, which sleeps 500 ms
  3213  idle 2 returns
  6764  idle 1 posts its notice, run 3 starts
  6817  session.text.ended   "Read the old notice."
```

A notice posted before the interrupt, such as a status notice, behaves better. It started no run: it waited in the inbox and reached the agent with the user's next prompt, ahead of it. `resume: false` made no difference while the hook ran, since such a notice still continued the same run.

So `onIdle`'s handler now takes a `signal`, aborted when the user interrupts the run. Once it aborts, OMH drops the stop's work and posts nothing.

**A throw** in the hook fails the user's run (`session.execution.failed`). The next prompt works, but the adapter must catch every rejection (rule 7).

This decides #15. OMH awaits the verification inside `onIdle`. The run stays open, a status notice says why (section 3), a prompt the user types meanwhile is kept (section 11), and the result's notice continues the same run. Work left running detached would post into a run of its own, which the user sees as the agent stopping and starting again, even after an interrupt. So OMH never leaves verification running detached. An interrupt or a restart sends the quest back to `build`, and the next stop verifies, as [what OMH does at a stop](#what-omh-does-at-a-stop) sets out.

## 5. Whether a question is pending

The agent's `question` tool opens a form, which `session.form.list` lists while it waits:

```json
{
  "title": "Questions",
  "metadata": { "kind": "question", "tool": { "messageID": "msg_…", "id": "stubcall_1" } }
}
```

The tool call blocks the run, so no stop happens while the question is open. Answered, it returns `{"answers":[["Yes"]]}` to the agent, and the stop that follows lists no form. Dismissed, it cancels the form and ends the run `interrupted`, with no stop. A form a plugin opens is listed the same way. `hasOpenQuestion` is `session.form.list` returning anything. At a stop, it can only be true for a form opened outside a tool call: by OMH outside a stop, as the budget question is (#26), by another plugin, or left open by an interrupt (section 8).

## 6. A question asked in plain text

A turn that ends "I fixed the bug. Should I also update the docs?" stops exactly like one that ends "Done: nothing to change.": one run, one stop, the same payload with `background: []`, and no event between the text and the stop that sets them apart.

So OMH cannot see such a question. The fallback is already in the design. The Conductor's prompt asks it to use the question tool, which holds the turn open (#23). A plain-text question then counts as a finished turn, and the review tied to its tree means that whatever the Conductor does after the user answers is checked again.

## 7. `/goal`

The goal plugin ships with OpenCode. Its `get` RPC, which any plugin can call through `ctx.rpc`, returns the session's goal or `null`:

```json
{
  "objective": "make the tests pass",
  "status": "active",
  "reason": "tests not run",
  "rounds": 1,
  "maxRounds": 50
}
```

`status` is `active`, `paused` or `complete`, and `rpc.opencode.goal.changed` events report each change. `/goal <objective>` starts a goal with a synthetic message whose metadata is `{ source: "goal" }`.

The goal's own idle hook judges each stop: it asks the model whether the goal is met, then continues the run with a synthetic or lets it end. It ran before OMH's hook, so OMH read that stop's verdict. At the first stop the goal was `active` after round 1. At the second it was already `complete`:

```text
   826  idle (OMH)   goal: active, rounds 1, "tests not run"
   828  OMH posts its status line
   838  session.inbox.enqueued   two synthetics, delivered in the order of request 3
   854  session.text.ended   "Ran the tests; all pass."
   877  idle (OMH)   goal: complete, "tests pass"
   879  session.execution.succeeded
```

```text
request 3:  user: Continue working toward the active goal. …
            user: OMH-STATUS: verify waits while the goal runs.
```

So OMH can append to the goal's turn: a notice posted from `onIdle` while the goal is active rides in the same request, right after the goal's continuation. `activeGoal` returns a goal only while `status` is `active`. A paused goal hands control back to the user, and a complete one has ended.

## 8. Human gates

A form OMH opens from the idle hook returns a typed answer, keyed by field, and the hook can await it as long as it needs (section 4):

```text
   469  form created   "OMH: the check is still red. Continue?"
  1735  form.replied   {"next":"continue"}
  1738  form state     {"status":"answered","answer":{"next":"continue"}}
  1743  OMH posts its notice, which continues the same run
```

An interrupt leaves the form open. Two seconds after it, `form.list` still listed the form, until the driver cancelled it, and its state turned `{"status":"cancelled"}`. That is the same orphan spike #5 found in `execute.before`, and the same fix applies. The idle handler's `signal` aborts on the interrupt, and an `ask` given that signal cancels its form and resolves `dismissed`. A dismissed question leaves the quest at `ask` with no answer, so the user's next prompt answers it.

**Measured later, on 2.5.1 and 2.6.0 (2026-12-17): the TUI doesn't show a form that a plugin opens in a session already on screen.** This spike answered its forms over the API, so it missed that. The host announces the form, but its `form.created` event carries no `location`, whether the form comes from the idle hook or from `execute.before`, and the TUI drops an event without one. The `question` tool's own form has one, and shows. A TUI reads a session's forms when it opens the session first, so only one started after the question shows it. That is [opencode#68534](https://github.com/anomalyco/opencode/issues/68534). 2.6.7 still has the fault: [the fix](https://github.com/anomalyco/opencode/pull/68535) was merged after it. Until every supported release has that fix, the package has a part that runs in the TUI (`packages/opencode2/src/tui.ts`), which has the TUI read the session's forms again. A host check opens a real TUI and fails if the question isn't drawn.

## 9. The agent behind a prompt, and the plan file's path

The `prompt` hook's payload is `{ sessionID, messageID, prompt, metadata, delivery }`, with no agent. It fires before the prompt is admitted. The session's selected agent is set by then. The TUI and `opencode run` call `session.switchAgent` before every prompt, so `session.get` in the hook returns the agent the prompt is for:

```text
TUI:    session.agent.selected   {"agent":"build"}
        14 ms later, the prompt hook: session.get().agent = "build"
driver: switchAgent("plan"), then a prompt:   agent = "plan"
        switchAgent("build"):   session.agent.selected {"agent":"build","previous":"plan"}
        then a prompt:          agent = "build"
```

A session that never switched agent has none, and it runs on the default agent, `build` unless config's `default_agent` names another. Only a client that prompts without choosing an agent leaves it unset.

The plan agent and the Conductor share one session, so the session cannot tell their edits apart. The tool hooks can: each carries the calling agent and, for `write`, the absolute path:

```json
{
  "tool": "write",
  "agent": "plan",
  "input": { "path": "<home>/.opencode/plan/probe-plan.md", "content": "…" }
}
```

So `ToolCall` now carries `agent`. OMH learns the plan file's path from the plan agent's last edit call in the quest.

## 10. Where the plan file sits

The host's plan plugin gives the plan agent these instructions and permissions:

```text
You are in Plan mode. Discuss the plan with the user directly in the conversation. Do not create or
update plan files unless the user explicitly asks you to; when they do, write them only in:
<home>/.opencode/plan
You remain in Plan mode until the user switches agents.
```

Its permissions deny every edit except under `<home>/.opencode/plan/`. A plan-agent write to `PLAN.md` in the project failed with "Cannot use write to modify files outside the Plan directory". The same write under `~/.opencode/plan/` succeeded. When the user switches away, the next request tells the agent "You are no longer the Plan agent".

So the plan file sits outside every work tree, and nothing about it needs a `.gitignore`. But the directory is shared by every project and session, and the plan agent writes no file unless the user asks for one. #29 has to change both. OMH's transform of the plan agent asks it to write the plan file, under a name unique to the task. The transform is the same for every session, so the name cannot carry the session's id, and OMH takes the exact path from the write. `inTree` stays false on 2.5.1, unless a user's own permission rule lets the plan agent write in the project.

The Conductor can still tick the plan's steps there. Once the session switched to `build`, an `edit` that ticked a step and a `write` that rewrote the file both succeeded, with the host's default permissions and no question. Neither touches the work tree, so a tick never changes the tree hash.

## 11. A second stop while verification runs

Within a run, the host never runs two idle hooks of one session at once, and it drops none. A synthetic that arrived while the hook slept 3 s, as a Scout's report would, started no second stop. It was delivered after the hook returned, in the same run, and the next stop followed that step:

```text
   835  idle, which sleeps 3,000 ms
  1895  session.inbox.enqueued   synthetic, as a Scout's report
  3848  idle returns
  3889  session.inbox.delivered
  3926  idle, which sleeps 500 ms
  4449  session.execution.succeeded
```

A prompt the user typed while the hook waited behaved the same way. The `prompt` hook fired at once, but the prompt waited. After the hook returned, the prompt and OMH's notice reached the agent in one request, the user's prompt first.

Two sessions' hooks overlap: one ran from 833 to 3846 ms and the other from 849 to 3864 ms. One session's hooks overlap too after an interrupt, since the next run can stop while the interrupted run's hook still runs (section 4). So the runner's queue for each session orders the dispatches, and a stop needs no id of its own: each one is a new stop, never a repeat.

## What OMH does at a stop

Put together, the answers give the runner (#15) one way to handle a stop, with no detached work:

1. **Skip a helper's stop.** A session with a `parentID` never drives the graph.
2. **Dispatch `idle`**, with `Idle.background` as a fact. `build` leaves only when no question is open, no report is still to come and no `/goal` runs (#12). A shell left running does not hold it, but for a run of the check (section 2, #164).
3. **Say why the session is busy.** The edge `build → verify` posts a status notice before the check and the Critic start, so the user sees which tree OMH is verifying (section 3).
4. **Await the stop's work** under the handler's `signal`: the `verify` effect, the `joined` it dispatches, and what follows, such as `diagnose` or an `ask`. Their notices continue the same run once the handler returns.
5. **On an interrupt, drop the stop.** Abort the check, the Critic and any open question, and post nothing. Dispatch `interrupted` as soon as the signal aborts, so it is queued ahead of the next run's stop. `interrupted` takes `verify` and `diagnose` back to `build`, spending no fix round, and the next stop verifies the tree as it is then. A receipt or a review that finished before the interrupt still counts for its tree. A status notice already queued reaches the agent with the user's next prompt, which is why its text only says what OMH started. The signal also aborts when the plugin stops, and then OMH dispatches nothing: resume takes over (step 7).
6. **Let a prompt answer a question.** At `ask`, an interrupt or a closed form leaves no answer. The user's next prompt then answers `continue`, so `ask` always has an exit.
7. **Resume the same way.** A restart that finds the quest at `verify` or `diagnose` dispatches `interrupted`, since the run that hosted the work is gone. So OMH never starts a run on its own after a reload.

Dropping the stop's work, rather than finishing it in the background, is deliberate. A user who interrupts usually changes course at once (section 4). A check left running would race the Conductor's next edits in the same work tree, and its notice would land on top of the new direction. Esc should also stop what the session spends, the Critic's tokens included. The cost is the interrupted work, which the next stop repeats unless it had finished. Each `interrupted` edge is bounded by the user, since taking it needs an interrupt.

## Changes to `HostPort`

Applied in `packages/core/src/host/` with this note:

| Change                                                                      | Why                                                                                                                                                                                                                                                            |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onIdle`'s handler takes a `signal`, aborted if the user interrupts the run | An interrupt does not stop the hook, and a notice posted after it restarts the agent, on top of the user's next prompt (section 4). An `ask` given the signal cancels its form (section 8). The fake's `emitIdle` takes the signal.                            |
| `ScopedHost` also aborts that signal when the plugin stops                  | As for `onToolBefore`: a reload would leave the hook's form open.                                                                                                                                                                                              |
| `Idle.background` counts `reports` apart from `shells`                      | A shell may be a server, which never ends, so only reports are pending work (section 2).                                                                                                                                                                       |
| `postNotice` takes a `Notice`: a one-line `label` and the `text`            | The user sees only the label, and the agent only the text (section 3). The fake refuses a label that is empty or spans lines.                                                                                                                                  |
| `ToolCall.agent`: the agent that made the call                              | The plan file's path comes from the plan agent's edit, in the session it shares with the Conductor (section 9).                                                                                                                                                |
| Contracts of `onIdle`, `postNotice` and `UserPrompt`                        | `onIdle` fires for helpers, never after an interrupt or a failure, and one stop at a time within a run, but not across an interrupt (sections 4 and 11). A notice's label shows at once, and a late notice starts a run. A helper's first message is a prompt. |

## Notes for later issues

- **#9, the adapter:**
  - Read `UserPrompt.agent` from `session.get` in the `prompt` hook. When it is unset, report the default agent: config's `default_agent`, else `build`.
  - Read the stop's `parentID` from `session.get` too. Count `background` by owner and kind: a shell the session owns is a shell, and any other job is a report. A session that `createHelper` started has no parent on the host, so none of its jobs is listed ([#8](helpers-and-render.md#4-what-reaches-the-parent)).
  - Give each idle hook in flight its own controller, and abort every one a session holds on that session's `session.execution.interrupted`. After an interrupt, two can be in flight (section 4).
  - Post a notice with `session.synthetic`: `description` set to the label, `metadata.source` set to `omh`, and `delivery` and `resume` left at their defaults.
  - Answer `hasOpenQuestion` with `session.form.list`. Answer `activeGoal` with the `opencode.goal` RPC's `get`: `{ text: objective }` while `status` is `active`, else `undefined`.
  - Build `ask` on `session.form.create`. Wait for `form.replied` or `form.cancelled`, or poll `form.get`, and call `form.cancel` when the signal aborts.
  - Catch every rejection in the idle hook, since a throw fails the user's run.
  - Map `ToolCall.agent` from the tool hook's `agent`.
- **#12, #13 and #21, the graph:** `pending` is `asking ∨ background.reports > 0`, so shells never hold `build` (section 2). At a stop, `asking` is true only for a form opened outside a tool call (section 5), but the guard costs one call. Add the event `interrupted`, with two edges and no effects: `verify → build` and `diagnose → build`. #13 accepts the user's interrupt as their bound. An interrupted diagnosis still counts as the one diagnosis, so the next red with the rounds spent asks the user. `goalActive` is read after the goal's own hook has judged the stop, so a goal that has just completed already reads as none.
- **#15, the runner:** handle a stop as [what OMH does at a stop](#what-omh-does-at-a-stop) says. `onIdle` awaits the effects its dispatch starts, and the joins they dispatch, without holding the dispatch queue. When its `signal` aborts, abort those effects, drop their results and dispatch `interrupted`. No effect runs detached. Resume at `verify` or `diagnose` dispatches `interrupted` instead of re-running the effect. A prompt at `ask` dispatches `answered` with `continue`, and a `dismissed` answer dispatches nothing. Ignore stops and prompts from sessions with a `parentID`. A prompt the user sends during a stop reaches the agent before OMH's notice, in the same request.
- **#26, the budget:** an interrupt OMH sends itself also aborts the signal of an idle handler in flight, so the Time-Turner dispatches `budget` before it interrupts: `interrupted` then finds the quest at `ask` and does nothing. The budget question runs outside any stop, under `ctx.signal`. The ship guard's question (#19) needs nothing new: it runs under `onToolBefore`'s signal (spike #5).
- **#21, notices:** each notice needs a label the user can read in one line, since that line is all the TUI shows. Add a `verifying` status on `build → verify`, rendered before the `verify` effect starts. Its text names the tree OMH started verifying, which stays true after an interrupt. While a goal runs, the goal's judge reads OMH's status line too, so keep it factual.
- **#23, the Conductor:** the prompt line asking for the question tool is the only defence against a plain-text question (section 6). In the idle payload, a subagent job's `agent` is the display name, `Explore`, not the id. A job a Scout leaves running counts as a report, so a Scout that starts a server would hold `build`. No permission sees it, so the adapter refuses a background run to an agent whose shell is an allowlist, as the Scout's is ([#8](helpers-and-render.md#8-jobs-a-helper-leaves-running)).
- **#29 and #30, the plan:** have OMH's transform of the plan agent ask it for a plan file under a name unique to the task, since the host's instructions say to write none unless asked and the directory is shared. Take the path from the plan agent's last edit call in the quest (`ToolCall.agent` is `plan`, `kind` is `edit`). The Conductor's ticks there need no extra permission on the host's defaults (section 10).
- **#8 and #20, helpers:** a helper that `createHelper` started may not send a shell to the background, and its session is removed with any job it left, as [spike #8](helpers-and-render.md#8-jobs-a-helper-leaves-running) settles.

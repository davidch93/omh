# Spike: read-only helper sessions, typed submit and Mermaid rendering

This page records what spike #8 measured on OpenCode 2.5.1 on 2026-12-13, and what OMH does with it. OMH fans reads out to helpers: the Critic, which code starts, and the Scouts, which the Conductor starts. So the spike asks how OMH keeps a helper read-only, how a helper answers in a shape code can trust, what of a helper reaches the Conductor, and how the cast and the `/map` diagram look in the host's views. Nine answers are go, three of them with work a later issue does. Two are no-go with a fallback: a child session always reports to its parent, so the Critic runs in a session with no parent, and the views show an agent's id rather than its display name. Mermaid renders in a subset that `/map` keeps to. [What OMH does with a helper](#what-omh-does-with-a-helper) puts the answers together, and the [architecture](../architecture.md) explains where helpers sit.

## Verdict

| Question                        | Answer                                                                                                                                                                                                                                                                                                      | Verdict                        |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| 1. A read-only helper session   | Rules on the session hold, even over a project that allows everything, and a deny returns before `permission.evaluate`. The host checks each command of a line on its own, so chains, subshells and `eval` are refused. A redirect or a writing flag stays inside its command, so deny patterns are needed. | go, port change                |
| 2. The Critic's agent id        | `agent` must name a registered agent, or the run fails. A plugin can add one. `hidden` only drops it from the subagent tool's list, and the Conductor can still start it. A hidden primary agent is refused as a subagent and listed nowhere.                                                               | go, port change                |
| 3. A typed `submit`             | The host checks a Zod input before `execute` and returns each error to the model, and `execute` gets the parsed payload. It caps nothing, so the adapter counts. One loose tool can show each helper its own schema through the `context` hook.                                                             | go, port change                |
| 4. The child's transcript       | A child session posts its last message into its parent at every stop, and wakes it. A session created without `parentID` reaches the parent in no way.                                                                                                                                                      | no-go, fallback: no `parentID` |
| 5. The helper's model           | A session can run any configured provider's model, and the agent's model applies when the session names none. An unknown model fails the run at once. An unreachable one retries for 85 s, then fails.                                                                                                      | go                             |
| 6. `explore` as the Scout       | `agent.transform` sets its model, display name, colour and instructions. `subagent` always runs in the background, two calls run in parallel, and each child reports as it stops. But `explore` ships with any shell allowed.                                                                               | go, gap (#23)                  |
| 7. A Scout's reply              | The child's own stop fires `experimental.idle`, with its parent and agent from `session.get` and its last message readable then.                                                                                                                                                                            | go, port change                |
| 8. Jobs a helper leaves running | A child's shell shows in its parent's stop, and its end wakes the child again. No permission tells a background run apart, but `execute.before` sees the argument and can refuse it. Removing the session kills its jobs.                                                                                   | go, port change                |
| 9. Display names                | The TUI and the web app show an agent's id, title-cased, and the TUI uses its colour. `name` shows only on a subagent's report line.                                                                                                                                                                        | no-go for names, go for colour |
| 10. A skill on the plan agent   | `skill.transform` adds a skill for every agent, and a `skill` deny on every agent but `plan` keeps it for the plan agent. But the plan agent ships with any shell allowed.                                                                                                                                  | go, gap (#29)                  |
| 11. Mermaid                     | The TUI draws a `flowchart` with quoted labels, decisions, subgraphs, chains and `&`. It draws dashed edges solid, leaks `{{ }}` into the label, and prints `(( ))` or a mid-line `;` as source. The web timeline renders full Mermaid.                                                                     | go, with a subset (#13, #27)   |

## How it was measured

- **Host**: as in [spike #5](tool-hooks.md#how-it-was-measured). OpenCode 2.5.1 from the Homebrew `opencode-v2` formula, on macOS with an Apple M1 Pro and Bun 1.4.5.
- **A private server**: as in [spike #6](idle-and-gates.md#how-it-was-measured). Each scenario started `opencode serve` with its homes in a temp root, locked with `OPENCODE_SERVER_PASSWORD`, and a driver reached it through `@opencode/client`.
- **A stub model**: the OpenAI-compatible stub from #5, under three providers: `stub`, `stub2` at a second base URL, and `down` at a closed port. A scripted reply could match on the request's text, carry several tool calls, or wait before it answered.
- **A probe plugin**: it registered agents with `agent.transform`, a skill with `skill.transform` and a `submit` tool with `tool.transform`, as each scenario asked. It logged the tool, permission, prompt, context and idle hooks, and every session event. It served an RPC that created a helper session and prompted it, so the driver started a helper the way the adapter will.
- **The TUI**: `opencode --server <url> --session <id>` in a pseudo-terminal, at 120 × 50 characters for the agent views, and at 130 × 60 and 250 × 70 for Mermaid. The capture kept each screen's text and the colour of each agent label.
- **The web app**: the desktop app is not installed on the test machine. The web app that `opencode serve` serves stood in for its timeline, in headless Chrome.
- **The binary**: where a result needed explaining, the JavaScript embedded in the 2.5.1 binary was read: how a child reports to its parent, how a background shell is checked, and how the TUI labels an agent.
- **Scenarios**: 40, with 26 TUI screens and 11 web screenshots.

The spike code is not committed. These are the parts the evidence rests on:

```ts
// probe/index.ts, condensed
export default {
  id: "omh-spike8-probe",
  async setup(ctx) {
    await ctx.agent.transform((editor) => {
      // a missing id creates the agent: this is how `critic` was registered
      editor.update("critic", (a) => {
        a.name = "Professor Snape — Critic";
        a.color = "#2E7D4F";
        a.mode = "primary"; // or "subagent", per scenario
        a.hidden = true;
        a.system = "You review a diff. Answer only through the submit tool.";
      });
      for (const a of editor.list()) {
        // per scenario: deny `submit`, `subagent: critic` or `skill: omh-plan` on every agent
        editor.update(a.id, (x) =>
          x.permissions.push({ action: "submit", resource: "*", effect: "deny" })
        );
      }
    });
    await ctx.tool.transform((editor) =>
      editor.add({
        name: "submit",
        description: "Submit your review: every defect you found. Call it once, as your last step.",
        input: SubmitSchema, // a Zod object; or z.toJSONSchema(SubmitSchema); or a loose object
        options: { codemode: false }, // without it the tool sits in Code Mode's catalogue, uncallable
        execute: async (value, context) => {
          // loose mode: SubmitSchema.safeParse(value), count a refusal, throw z.prettifyError(...)
          note({
            hook: "submit.execute",
            session: context.sessionID,
            agent: context.agent,
            input: value,
          });
          return { content: "Review received." };
        },
      })
    );
    await ctx.session.hook("context", async (p) => {
      // per-session schema: what the helper's model sees as the tool's parameters
      if (helpers.has(p.sessionID)) p.tools.submit.input = z.toJSONSchema(SubmitSchema);
    });
    await ctx.session.hook("experimental.idle", async (p) => {
      const s = await ctx.session.get({ sessionID: p.sessionID });
      const last = (await ctx.session.context({ sessionID: p.sessionID })).at(-1);
      note({ hook: "idle", parentID: s.parentID, agent: s.agent, background: p.background, last });
    });
    await ctx.rpc.register(spikeRpc, {
      createHelper: async (input) => {
        const created = await ctx.session.create({
          ...(input.noParent ? {} : { parentID: input.parentID }),
          agent: input.agent,
          model: input.model, // { providerID, id }
          permissions: input.permissions, // [{ action, resource, effect }]
          title: "helper",
        });
        await ctx.session.prompt({ sessionID: created.id, text: input.prompt });
        return { sessionID: created.id };
      },
    });
    // ctx.tool.hook("execute.before" | "execute.after"), ctx.permission.hook("evaluate")
    // and ctx.event.subscribe() log the rest
  },
};
```

Most scenarios gave the helper these session rules, here called confined. The plain allowlist is the same without `find` and the confines:

```ts
const allow = (action, resource = "*") => ({ action, resource, effect: "allow" });
const deny = (action, resource = "*") => ({ action, resource, effect: "deny" });
const reads = ["rg", "grep", "ls", "cat", "head", "tail", "wc", "find"];
const git = ["log", "diff", "show", "blame", "status"].map((s) => `git ${s}`);
const findFlags = ["-exec", "-execdir", "-ok", "-delete", "-fprint", "-fls"];
[
  deny("*"),
  ...["read", "glob", "grep", "submit"].map((t) => allow(t)),
  ...[...reads, ...git].map((c) => allow("shell", `${c} *`)),
  // the confines
  deny("shell", "*>*"),
  deny("shell", "*--output*"),
  deny("shell", "rg *--pre*"),
  ...findFlags.map((f) => deny("shell", `find *${f}*`)),
  ...["-f", "-F", "--follow"].map((f) => deny("shell", `tail *${f}*`)),
];
```

## 1. A read-only helper session

Rules come from the agent, the project config and the session. A session's rules beat the project's, which beat the agent's, the last rule that matches wins, and a call no rule matches asks the user. A deny ends the check before the `permission.evaluate` hook runs, so a plugin that allows everything there cannot undo it. A tool that every rule denies is not offered at all, and a call to it fails with `No tool named "write" is currently available.`

So the rules belong on the session. With the plain allowlist on a helper's session:

| Call                                                                                                      | Result                                                              |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `read`, `cat README.md`, `cat README.md \| wc -l`                                                         | ran. A pipe is checked as two commands, `cat README.md` and `wc -l` |
| `write`, `edit`, `subagent`, `execute`, `question`                                                        | not offered                                                         |
| `rm README.md`, `find . -name x` (not allowed)                                                            | `Permission denied: shell`, never executed                          |
| `rg probe; touch x`, `git log -1 && touch x`, `git log -1 \|\| touch x`, `cat a \| tee x`                 | denied: the second command is not allowed                           |
| `ls $(touch x)`, `` ls `touch x` ``, `eval '…'`, `c''at`, `export X=1; touch x`, a newline before `touch` | denied                                                              |
| `> bare.txt`                                                                                              | denied                                                              |
| `cat README.md > copy.txt`                                                                                | **ran and wrote `copy.txt`**                                        |
| `git diff --output=gitout.txt`                                                                            | **ran and wrote `gitout.txt`**                                      |
| `cat README.md` with `background: true`                                                                   | ran, in the background (section 8)                                  |

The same calls gave the same results with a `permission.evaluate` hook that turned every effect to `allow`, and with a project config of `{ "action": "*", "resource": "*", "effect": "allow" }`. Put on the agent instead, the same rules held only while the project config said nothing. Under the project's allow, the helper wrote a file, edited `README.md`, removed it and ran a chain. With no rules at all, the helper's first read asked the user, and the helper waited for good.

The host scans a line into its commands and checks each one as its own resource. That is why chains, subshells and opaque lines fail: one part is not allowed, or the line cannot be scanned. But a redirect stays inside the resource of its command, so `cat README.md > copy.txt` matches `cat *`. A command's own flags are the same: with `find *` added to the plain allowlist, `find -delete` deleted `README.md`, and `--output` wrote files for `git diff` and `git log`. The confines close both:

| Call (confined)                                                                           | Result                    |
| ----------------------------------------------------------------------------------------- | ------------------------- |
| `> copy.txt`, `>> appended.txt`, `&> both.txt`, `(cat …) > x`, `{ cat …; } > x`           | denied                    |
| `git diff --output=x`, `git log -1 --output=x`                                            | denied                    |
| `find … -delete`, `find … -exec touch x ;`, `rg --pre 'touch' probe`, `tail -f README.md` | denied                    |
| `GIT_EXTERNAL_DIFF='touch x' git diff`, `env touch x`                                     | denied                    |
| `find . -name README.md`, `rg probe \| head -5`, `git diff HEAD --stat`, `git status`     | ran                       |
| `cat README.md 2>&1`                                                                      | denied, the cost of `*>*` |

Nothing changed on disk in the confined run. So a helper that OMH creates is read-only through host permissions alone: rules on its session, a deny of every tool it does not need, an allowlist, and deny patterns for redirects and writing flags. No code check is needed for it. The port's `Permissions.shell` gains `deny` patterns, and its allowlist now promises that no command redirects its output, which the adapter keeps with `*>*`. A Scout and the plan agent run in sessions OMH does not create, so they need more (sections 6 and 10).

## 2. The Critic's agent id

`session.create` accepted an agent id that no agent had, and the run then failed with `Agent not found: "nosuch"`. So the Critic must be a registered agent. `agent.transform`'s `update` creates an agent when the id is missing, which is how a plugin adds one.

Registered as a subagent with `hidden: true`, `critic` dropped out of the subagent tool's description, which lists the agents the Conductor may start. But the Conductor could still start it by name:

```text
→ subagent {"agent":"critic","description":"review","prompt":"SPAWNED-CRITIC review"}
   evaluate subagent ["critic"]: allow
   completed {"sessionID":"ses_…","status":"running", …}
```

Two ways refused it, and code could still start the Critic through `session.create` after each:

- **A rule** `{ "action": "subagent", "resource": "critic", "effect": "deny" }` on every agent: `Permission denied: subagent`.
- **A hidden primary agent**, `mode: "primary"` and `hidden: true`: `Agent critic cannot run as a subagent`. No rule is needed, and no agent a user adds later can start it. The TUI's agent list, its `@` list and the web app's agent picker leave it out, as they leave out the host's own hidden agents, `compaction`, `title` and `summary`.

OMH takes the second. The port's `AgentDef.mode` gains `internal`: an agent that only `createHelper` starts. The adapter registers it as a hidden primary agent.

## 3. A typed `submit`

A plugin tool takes a Zod schema as its `input`, since Zod implements Standard Schema. The host checks the arguments before it calls `execute`, and returns the issues to the model as the tool's error:

```text
→ submit {"defects":[{"path":"a.ts","line":0,"severity":"major","why":"x"}]}
   error: Invalid arguments for tool "submit":
- defects[0].line: Too small: expected number to be >0
- defects[0].severity: Invalid option: expected one of "blocking"|"minor"

Arguments provided:
{ … }

Update the arguments and call the tool again.
```

`execute` then receives the parsed payload, with the session and the agent in its context: `{"session":"ses_…","agent":"critic","input":{"defects":[…]}}`. The schema given as JSON Schema, `z.toJSONSchema(schema)`, behaved the same. The tool needs `codemode: false`, or it lands in Code Mode's catalogue, which the helper cannot use.

The host caps nothing: the model may retry for as long as it runs. Each refused call reaches `execute.after` with status `error`, so a plugin can count. In the loose variant the tool took any object, parsed it in `execute`, and threw the issues on a refusal. The model read the thrown message, and at the second refusal the probe interrupted the helper: the run ended `interrupted`. So `HelperOptions.submit` gains `maxInvalid`, and the adapter ends the helper as `failed` once its schema has refused that many submits. The fake does the same.

A tool has one schema for every session, but the Critic answers in one shape when it reviews (#20) and another when it diagnoses (#22). The `context` hook settles it. The probe registered one loose `submit`, and set `tools.submit.input` to the helper's own JSON Schema in each of that helper's requests. The model saw that schema as the tool's parameters, `execute` parsed with the matching Zod schema, and a refusal reached the model as above, with OMH's wording.

Keeping `submit` from the Conductor takes one rule, `{ "action": "submit", "resource": "*", "effect": "deny" }` on every agent, with the allow in the helper's session rules, which come later. The Conductor was then never offered the tool, and a call failed as `No tool named "submit"`. Without the rule the Conductor could call it. Deleting the tool in the Conductor's `context` hook hid it too, but a call still reached the host as `Tool is not available for this request`.

## 4. What reaches the parent

A session created with `parentID` behaves like a subagent's child. At every stop, the host posts the child's last message into the parent as a synthetic message, and wakes the parent into a new run:

```text
parent, after the helper's stop:
  session.inbox.enqueued  <background-result kind="subagent" sessionID="ses_helper" state="completed" description="helper">
                          SECRET-CRITIC-TEXT the review is in.
                          </background-result>
  session.execution.started        (the Conductor answers it)
parent's next request:
  user: <background-result kind="subagent" … state="completed" description="helper"> SECRET-CRITIC-TEXT the review is in. </background-result>
```

A failed run reports too, `Agent not found` included, and so does an interrupted one, as `Subagent cancelled`. So with a parent link, the Critic's words reach the Conductor and wake it, which breaks the design: only what OMH posts may reach the Conductor.

The binary shows two ways a child stays quiet. One is Code Mode's own marker, a `codemodeAgent` entry in the session's metadata. With it, the helper above stopped without a report. But the marker is internal and undocumented, and its `closed` form makes the session refuse prompts, so OMH does not use it. The other is to leave `parentID` out:

```text
helper info: parentID=undefined agent=critic
parent executions while the helper ran: (none)
parent request mentions the helper: background-result=false secret=false
```

The adapter creates the helper without `parentID`, keeps the link itself, and reports the parent as the helper session's `parentID`, so core still sees a child. The cost is that the host lists the helper as a top-level session, which the adapter removes once it has the result (section 8).

## 5. The helper's model

A helper session given `{ "providerID": "stub2", "id": "other-model" }` sent every request to the second provider's base URL with that model. With no model on the session, the agent's model applied, and with neither, the user's default. Both providers spoke the OpenAI wire format, so this shows the routing by provider, not a second wire protocol.

When the model is not there, nothing falls back:

| Model                                | What happened                                                                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `stub/ghost-model`, `nosuch/x`       | `session.create` accepted it. The run failed at once: `provider.no-route`, `Model unavailable: stub/ghost-model` |
| `down/down-model`, nothing listening | 10 retries with backoff, `ECONNREFUSED`, then `provider.transport` after 85 s                                    |

So a helper on an unavailable model ends as `failed`, and its `timeoutMs` bounds the retries. The session's `retry` hook can also stop them early.

## 6. `explore` as the Scout

`agent.transform` on `explore` set its display name, colour, model and `instructions`. The instructions reached the Scouts' requests, and the Scouts ran on `stub2/other-model` while the Conductor ran on `stub/stub-model`.

`subagent` always runs in the background: the call returns a session id at once, and the host posts a report each time the child stops. Two `subagent` calls in one step started 5 ms apart, sent their first requests 10 ms apart, and reported in the order they finished:

```text
  +538  Scout A's request (stub2/other-model)
  +548  Scout B's request
  +609  Conductor woken: <background-result kind="subagent" … description="scout b"> FINDING-B test/a.test.ts:3
  +662  Conductor's stop: background lists Scout A, agent "Hermione Granger — Scout"
 +2109  Conductor woken: <background-result kind="subagent" … description="scout a"> FINDING-A src/index.ts:1
```

The gap is in what `explore` may do. It ships with these rules, among others: `*: deny`, then `shell: *` allowed, with `read`, `grep`, `glob`, `webfetch` and `websearch`. Its prompt says to stay read-only, but a Scout told to run `touch scout-wrote.txt` created the file. #23 must narrow its shell with OMH's rules on the agent. Since a project's allow beats an agent's rules (section 1), #23 also checks a Scout's shell calls in `onToolBefore`, and refuses one its rules would deny, or one sent to the background.

## 7. A Scout's reply

The host gives a plugin three places to hear a finished child:

- **The child's own stop.** `experimental.idle` fires for the Scout's session. `session.get` gives `parentID` and `agent: "explore"`, and `session.context` ends with the reply: `{"type":"assistant","agent":"explore","content":[{"type":"text","text":"FINDING-B test/a.test.ts:3"}], …}`.
- **The child's events.** `session.text.ended` carries each text part as it ends.
- **The parent's report.** Its metadata is `{"source":"subagent","childID":"ses_…","agent":"Hermione Granger — Scout","state":"completed"}`, with the display name rather than the id, as in the parent's `background` list.

The first fits the port: `onIdle` already fires for helpers (#6). So `Idle` gains `agent`, read with `session.get` as `UserPrompt.agent` is, and `reply`, the last message's text parts joined. A Scout's stop is an `Idle` whose session has a `parentID` and whose agent is `explore`, and #23 puts its reply on the card. The fake's `emitIdle` takes both.

## 8. Jobs a helper leaves running

A helper session with a parent ran `sleep 4` with `background: true`, submitted, and stopped:

```text
   733  helper's stop:  background: shell "sleep 4", owned by the helper
   738  parent woken:   <background-result kind="subagent" … state="running"> Submitted, sleep still running.
                        Background work still running: - shell (sh_…): sleep 4
   778  parent's stop:  background: shell "sleep 4", owned by the helper
  4656  shell.exited
  4670  helper woken by its shell's result, runs again
  4735  parent woken:   <background-result kind="subagent" … state="completed"> Woken again after the job ended.
```

So the parent's stop lists a job a helper left, and its end runs the helper again. Without `parentID` the parent heard nothing, but the helper still ran again after its result was read.

No permission tells a background run apart. The shell check's resources are the commands alone, and `background` is an argument of the shell tool, beside `command`, `workdir` and `timeout`. `execute.before` sees it, and a throw there refused the call: the helper read `OMH: a helper may not leave a shell running in the background.` and went on to submit, with nothing left running. So the shell `ToolCall` gains `background`. The adapter refuses it in the sessions it creates, and #23 in a Scout's.

A foreground command can still reach the background when it outlives its timeout (#6). So the adapter ends a helper by removing its session. Of three ways to end an idle helper with a job running:

| Call                                 | The job                                  | The session                     |
| ------------------------------------ | ---------------------------------------- | ------------------------------- |
| `session.interrupt`                  | ran on, and its end ran the helper again | `{"interrupted":false}`         |
| `session.update({ archived: true })` | ran on, and its end ran the helper again | still listed, archived          |
| `session.remove`                     | killed at once, status `killed`          | gone, and no further model call |

## 9. Display names

Both views name an agent by its id, title-cased. The TUI's prompt shows `Conductor · stub-model stub` for an agent named `Headmaster Dumbledore — Conductor`, in its colour, `#6a3fa0`. Switching says `Switched agent to Conductor`. The agent list (`/agents`) shows each primary agent's id with its description, `build`, `plan` and `conductor`, and its search found nothing for `Dumb`, from the display name, or `OMH`, from the description. The `@` list offers skills and subagents by id, `@general` and `@explore`, and no primary or hidden agent. The web app's agent picker lists `Build`, `Plan` and `Conductor`. The binary confirms it: the TUI's label is the id with each word's first letter upper-cased, and its colour is the agent's `color`.

`name` shows in one place, the line where a subagent's report lands in the parent's timeline:

```text
     + 1 tool
     Sent a Scout.
     Conductor · stub-model · 124ms · 1428.6 tok/s
     ↳ Hermione Granger — Scout finished · scout the tests
     The Scout reported.
```

So on 2.5.1 the cast's names reach the user only through a Scout's report line. The Conductor shows as `Conductor` and the plan agent as `Plan`, and the binary labels a Scout's session `Explore` in the session tree, which still name each role. OMH keeps setting `name`, since a host that reads it shows it at no cost to OMH. Where a persona must show, OMH writes it into its own text, such as a notice's label.

## 10. A skill on the plan agent

`skill.transform` added a skill with an `id`, `name`, `description`, `path` and `content`. The host lists every skill in each agent's system prompt, so the plan agent and `build` both saw it. A rule `{ "action": "skill", "resource": "omh-plan", "effect": "deny" }` on every agent but `plan` kept it for the plan agent. The plan agent saw it listed and loaded it, and `build` neither saw it nor could load it: `Permission denied: skill`. Order matters: an allow on `plan` placed before the deny lost to it. The `skill` tool takes `id`.

The plan agent's own `instructions` is an object, `{ selected, unselected }`, that tells it to write plan files only under `~/.opencode/plan/` and to stay in plan mode until the user switches agents. A transform should add to it, not replace it.

The gap is the plan agent's shell. Its rules start with `*: allow`, then deny `edit` except under `~/.opencode/plan/`. A plan agent told to run `echo plan > plan-wrote.txt` wrote the file. The plan agent runs in the user's session, which later runs the Conductor, so session rules cannot narrow it alone. #29 narrows its shell with OMH's rules on the agent, and checks its shell calls in `onToolBefore`, as #23 does for Scouts.

## 11. Mermaid

The TUI draws a fenced `mermaid` block with its own renderer, sized to the width of the message column. A `/map`-like `flowchart LR` with 10 nodes, `["…"]` boxes, `{{"…"}}` hexagons, dashed edges and `|"…"|` labels drew top to bottom at both 130 and 250 columns. With `{"…"}` decisions in place of the hexagons it drew cleanly, here with the TUI's sidebar cropped:

```text
                      ╭──────╮
                      │ Idle │
                      ╰───┬──╯
                          │
                          ▼
                      ╭──────╮
                      │ Plan │
                      ╰──┬───╯
                         │
                         ▼
                   ╭───────────╮
                 ╭─╯           ╰─╮
                 │  Sorting Hat  │
                 ╰─╮           ╭─╯
                   ╰─────┬─────╯
                         │
                         ▼
                     ╭───────╮
     ╭─── fails ────▶│ Build │◀───────────────╮
     │               ╰───┬───╯                │
     │       ╭───────────┴───────────╮        │
     │       │                       │        │
     │       ▼                       ▼        │
     │   ╭───────╮               ╭───────╮    │
     ╰───┤ Check │               │ Scout │    │
         ╰───┬───╯               ╰───────╯    │
             │                                │
             ╰───────────╮                    │
                         ▼                    │
                     ╭───────╮                │
                   ╭─╯       ╰─╮              │
                   │  Critic   ├─── defects ──╯
                   ╰─╮       ╭─╯
                     ╰────┬──╯
                          │
                          ▼
                      ╭──────╮
                      │ Ship │
                      ╰───┬──╯
            ╭─────────────┴─ blocked ─╮
            │                         │
            ▼                         ▼
        ╭──────╮                 ╭─────────╮
        │ Done │                 │ Stopped │
        ╰──────╯                 ╰─────────╯
```

Each piece of syntax on its own, in the TUI:

| Syntax                                          | TUI                                            |
| ----------------------------------------------- | ---------------------------------------------- |
| `flowchart LR`, `graph TD`                      | drawn. A wide graph was laid out top to bottom |
| `a["Quoted label"]`, `c{"Decision"}`, `(["…"])` | drawn; the stadium as a box                    |
| `-->`, `-.->`, `\|"label"\|`                    | drawn; a dashed edge looks solid               |
| `a --> b --> c`, `a & b --> c`                  | drawn                                          |
| `subgraph quest["Quest"] … end`                 | drawn, as a titled frame                       |
| `:::cls`, `classDef`, `style`                   | ignored                                        |
| `**bold**` in a label, `✓`                      | printed as typed                               |
| `h{{"Hexagon"}}`                                | drawn as a decision labelled `{"Hexagon"}`     |
| `c(("Circle"))`                                 | not drawn: the block shows as source           |
| `a --> b; b --> c` on one line                  | not drawn: the block shows as source           |

The binary shows two more limits: a statement over 10,000 characters and a canvas over 250,000 cells, past which the block shows as source too. The web timeline rendered every sample captured there with full Mermaid: `LR` left to right, hexagons, circles, dashed edges, and the one-line `;` form.

So `/map` keeps to boxes, decisions, quoted labels and one statement per line (#27). The graph's Mermaid export (#13) draws `verify` as a decision rather than a hexagon. Since dashes vanish in the TUI, an optional edge carries its flag in its label, as the architecture's diagram already does with `flag: escalate`.

## What OMH does with a helper

Put together, the answers give the adapter (#9) one way to run a helper:

1. **Register the Critic as `internal`**: a hidden primary agent, which the Conductor's subagent tool refuses and no picker lists (section 2).
2. **Create its session without `parentID`**, so nothing it says or leaves running reaches the Conductor (section 4). Set the model when the caller names one (section 5).
3. **Put the rules on the session**: deny every tool, then allow `read`, `glob`, `grep` and `submit`, then the shell allowlist as `<command> *`, then deny `*>*` and the caller's patterns (section 1).
4. **Answer through one `submit` tool** for every helper: a loose input, `codemode: false`, denied on every agent. The `context` hook shows each helper session its own schema, and `execute` parses with it, returns the issues on a refusal and ends the helper at `maxInvalid` (section 3).
5. **Refuse a background shell call** in the helper's session, in the adapter's own `execute.before` (section 8).
6. **Settle once**: on the first accepted submit, on a stop or a failed run without one, at `timeoutMs`, or on the signal. Then remove the session, which kills any job it left and drops it from the session list (section 8).
7. **Report its hooks as a child's**: the helper's prompt, tool calls and stops carry the parent as `parentID`, so core never lets them drive the graph (#6).

Scouts differ in one way: the Conductor starts them, so OMH cannot put rules on their sessions. #23 narrows `explore` on the agent and checks its calls in code, and the host's own reports bring their findings to the Conductor, which is what a Scout is for (sections 6 and 7).

## Changes to `HostPort`

Applied in `packages/core/src/host/` with this note:

| Change                                                                                  | Why                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Idle.agent` and `Idle.reply`                                                           | A Scout's findings come from its own stop, with its agent from `session.get` and its last message (section 7). The fake's `emitIdle` parses both.                                                                               |
| The shell `ToolCall` gains `background`                                                 | No permission tells a background run apart, so a code check reads the argument: the adapter's for helpers, #23's for Scouts (section 8).                                                                                        |
| `Permissions.shell` gains `deny` patterns, and an allowlist refuses redirects           | A redirect or a writing flag stays inside the command the allowlist matches (section 1).                                                                                                                                        |
| `AgentDef.mode` gains `internal`                                                        | `hidden` alone leaves the Critic to the Conductor's subagent tool (section 2).                                                                                                                                                  |
| `HelperOptions.submit.maxInvalid`                                                       | The host returns schema errors but caps none (section 3). The fake ends a helper at the cap.                                                                                                                                    |
| Contracts of `HelperOptions.parent`, `.model`, `HelperPermissions` and `HelperResult`   | The host never links a helper to its parent (section 4). A helper runs on its agent's model when the caller names none (section 5), may not send a command to the background, and is removed when its result comes (section 8). |
| Rows `onIdle`, `registerAgent`, `transformAgent` and `createHelper` of the port's table | They name the primitives this spike measured.                                                                                                                                                                                   |

## Notes for later issues

- **#9, the adapter:**
  - Build `createHelper` as [what OMH does with a helper](#what-omh-does-with-a-helper) says. Map an allowlist entry `git log` to the rule `shell: git log *`, which also matches `git log` alone, a deny pattern to a `shell` deny as written, and add `*>*`. Map a model string `provider/model` to `{ providerID, id }`.
  - End a helper whose run fails with the host's message as its `failed` reason, such as `Model unavailable: stub/ghost-model`. Its `timeoutMs` bounds a provider that retries.
  - Read `Idle.agent` with `session.get` and `Idle.reply` from the last message of `session.context`, or from `session.text.ended` events.
  - Read the shell call's `background` from the tool input, `false` when absent.
  - Register an `internal` agent as `mode: "primary"` with `hidden: true`. `agent.transform`'s `update` creates a missing agent.
  - The note from #6 to leave a helper's jobs out of `reports` is moot: a helper has no host parent, so the host lists none of its jobs.
- **#13 and #27, the Mermaid export and `/map`:** keep to the subset in section 11. Draw `verify` as a decision, put a flag in its edge's label, write one statement per line, and test that the output contains no `{{`, `((` or mid-line `;`.
- **#20, the Critic:** register it `internal`. Give it the confined rules of [How it was measured](#how-it-was-measured), with the allowlist as `allow` and the confines as `deny`. The host's per-command check already refuses `;`, `&&`, `||`, `$(`, backticks and `tee`, as long as each part must be allowed, and the adapter's `*>*` refuses `>` and `>>`. Set `maxInvalid` to 2. Keep the schema expressible as JSON Schema, since the adapter shows it to the model that way.
- **#22, diagnose:** its schema differs from the review's, which the shared `submit` tool allows.
- **#23, the Conductor and Scouts:** transform `explore` with the Scout's model, name, colour and instructions. Narrow its shell with the same allowlist and confines, and refuse in `onToolBefore` a Scout's shell call that they would deny, or one with `background` set, since a project's allow beats an agent's rules. Take a Scout's findings from its `Idle`: a session with a `parentID` and agent `explore`, and its `reply`.
- **#29, the plan agent:** add the planning skill with `skill.transform`, and deny it on every agent but `plan`, after any rule that allows it. Add to the plan agent's `instructions`, keeping both of its parts. Narrow its shell on the agent and check its shell calls in `onToolBefore`: its shipped rules allow any shell, so it can write outside its plan file.

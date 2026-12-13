# Spike: pinned entries, compaction, context hook and budget interrupt

This page records what spike #7 measured on OpenCode 2.5.1 on 2026-12-13, and what OMH does with it. It asks four things. Can OMH keep the plan and the quest card in the agent's context by key? Can it cut stale output from each request without breaking the prompt cache? Does the host report usage often enough to meter a budget? Can OMH stop a run cleanly when the budget is spent? All four answers are yes, with the limits below. The [architecture](../architecture.md) explains where the card, masking and the budget fit.

## Verdict

| Question                   | Answer                                                                                                                                                                                                                                                                                                                                                                                                                                           | Verdict         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------- |
| 1. Keyed entries           | Written and replaced by key. The agent reads a change at its next step, appended after its history. The same text again announces nothing. Entries survive compaction, revert and fork, and a compaction moves them into the system prompt. **Removal works**, so no empty fallback.                                                                                                                                                             | go, port change |
| 2. The `compaction` hook   | It receives the summary request before each attempt, and the summary runs either way. An entry written there reaches the agent right after the summary. A throw fails the compaction, and a failed automatic compaction fails the run.                                                                                                                                                                                                           | go, port change |
| 3. The `context` hook      | A change reaches that request only: the history stays as it was. Every mid-run request ends on a tool output. **A throw fails the run**, and a request left ending on the assistant is sent as it is, so Claude refuses it and the run fails. The request an agent's step limit forces ends that way too.                                                                                                                                        | go, port change |
| 4. The prompt cache        | Over 40 turns on Claude Sonnet 4.6, with the masking boundary moving every 20 turns, 97.3% of prompt tokens were cache reads. The cache missed on the first request of turns 20 and 40 only, where a simulated cache put the misses. On the simulation, moving every turn fell to 69.8%. **One prompt that runs 80 steps holds one user turn, so a boundary counted in turns never moves.** Counted every 20 steps, it cut prompt tokens by 47%. | go, port change |
| 5. `session.usage.updated` | Running totals, after each model request, a compaction's included, and never for an interrupted one. Input, output, reasoning, cache reads and cache writes are disjoint fields, and the cost is always a number.                                                                                                                                                                                                                                | go, port change |
| 6. `session.interrupt`     | It stops the run at once, from an RPC or from a plugin's own event handler. The request in flight ends unreported, a running tool is killed, and no idle stop follows. The user's next prompt runs on a valid history. It takes no reason.                                                                                                                                                                                                       | go, port change |

## How it was measured

- **Host**: OpenCode 2.5.1, the Homebrew `opencode-v2` formula. Hardware: macOS on an Apple M1 Pro. Tools: Bun 1.4.5.
- **A private server**, as in spikes #5, #6 and #8: `opencode serve` on a free port, with its homes in a temp root and `OPENCODE_SERVER_PASSWORD` set, so the user's own OpenCode was never touched.
- **A stub model** that speaks two wire formats. Under OpenAI's chat completions API it adds cached and reasoning tokens to its usage, with an automatic prefix cache in OpenAI's documented steps. Under Anthropic's Messages API it streams signed thinking blocks, text and tool calls. It refuses what Claude refuses: a request that ends on an assistant message, and a tool call with no result after it. It simulates Anthropic's documented prompt cache: an entry at each `cache_control` breakpoint, a read when a breakpoint finds an earlier entry at most 20 blocks back, a prefix that runs from tools to system to messages, and nothing under 1,024 tokens. Tokens are counted as characters divided by 4. The six masking modes in section 4 were compared on this simulation.
- **Providers**: `claude`, the host's own `anthropic-compatible` package pointed at the stub, with `claude-sonnet-4-6` priced at Sonnet 4.6's list prices; and `stub`, OpenAI-compatible, with one unpriced model and one priced the same way.
- **A real model**, for one run: Claude Sonnet 4.6 through OpenCode's `claude-agent` integration, signed in with a Claude subscription. The integration runs Claude Code through the Agent SDK, with OpenCode's system prompt and tools. Its cache counts matched the API usage that Claude Code recorded for each request.
- **A probe plugin**: it logged every hook payload and session event, with timestamps. Through an RPC it wrote, removed and listed entries and interrupted sessions with its own plugin context, the same way the adapter will. Depending on its options, it masked requests in the `context` hook by age, in user turns or in steps (section 4), wrote the card in the `compaction` hook, threw in either hook, or interrupted from its usage handler.
- **Scenarios**: 30 on the stub, among them 40-turn runs in six masking modes, one prompt that runs 80 steps in four, a revert to each of three points, two kinds of fork, an automatic compaction with its retry, two compactions in a row, an agent's step limit, and an interrupt during a model call, during a tool and from the usage handler. One more ran on the real model: 40 turns in the masking mode OMH takes.
- **A binding check**: the rule recent Claude models apply to thinking blocks (section 3), run on every request the stub logged. A thinking block that is kept needs the system prompt, the tools and every message before it, thinking aside, to match the request that wrote it, and the thinking before it may be dropped only as a leading run, oldest first.

The spike code is not committed. These are the parts the evidence rests on:

```jsonc
// opencode.json of the probe project: the Anthropic-format provider
{
  "providers": {
    "claude": {
      "package": "@opencode/ai/providers/anthropic-compatible",
      "settings": { "baseURL": "http://127.0.0.1:<port>/anthropic/v1", "apiKey": "stub-key" },
      "models": {
        "claude-sonnet-4-6": {
          "capabilities": { "tools": true },
          "limit": { "context": 300000, "output": 32000 },
          "cost": [{ "input": 3, "output": 15, "cache": { "read": 0.3, "write": 3.75 } }]
        }
      }
    }
  }
}
```

```ts
// The probe's mask by age in user turns: the boundary moves only in steps of `batchTurns`.
const turnsOf = (messages) => {
  let turn = 0;
  return messages.map((m) => (m.role === "user" && !isToolResult(m) ? ++turn : turn));
};
await ctx.session.hook("context", async (p) => {
  const turns = turnsOf(p.messages);
  const now = turns.at(-1) ?? 0;
  const boundary = Math.floor(now / batchTurns) * batchTurns - minAgeTurns;
  p.messages.forEach((m, i) => {
    if (turns[i] > boundary) return;
    for (const part of m.content) {
      const text = toolOutput(part);
      if (text !== undefined && text.length >= minChars)
        setToolOutput(part, `[omh: output masked …]`);
    }
    m.content = m.content.filter((c) => c.type !== "reasoning");
  });
});

// Counted in steps instead: a tool message belongs to the assistant message before it. A step's
// reasoning was written by the request before it, so reasoning goes up to and including the step
// where the boundary last moved.
const stepsOf = (messages) => {
  let step = 0;
  return messages.map((m) => (m.role === "assistant" ? ++step : step));
};
```

```ts
// The budget's stop, from the plugin's own event handler.
ctx.event.subscribe(async (e) => {
  if (e.type !== "session.usage.updated" || spent(e.tokens) <= limit) return;
  await ctx.session.interrupt({ sessionID: e.sessionID }); // → { interrupted: true }
});
```

## 1. Keyed entries

`ctx.session.instructions.entry.put({ sessionID, key, value })` writes an entry, and a second put under the same key replaces it. The value is any JSON. A string is shown as it is, and an object as indented JSON. The change is not sent at once. At the agent's next step boundary the host emits `session.instructions.updated`, and appends one user message to the request, after the history and before the next prompt. Mid-run, it goes after the tool result. The probe wrote `omh.plan` between turns 1 and 2, then replaced it and added `omh.card` before turn 3, then removed `omh.plan` before turn 5. The requests carried:

```text
turn 2  <system-update> &lt;context key="omh.plan"&gt; PLAN-V1 - [ ] 1. &lt;b&gt;step&lt;/b&gt; &amp; more &lt;/context&gt; </system-update>
turn 3  <system-update> &lt;context key="omh.card"&gt; { "quest": "deep", "node": "build" } &lt;/context&gt;
        The context under "omh.plan" changed and supersedes the previous value: &lt;context key="omh.plan"&gt; PLAN-V2 replaced … </system-update>
turn 5  <system-update> The context under "omh.plan" no longer applies. Disregard it. </system-update>
```

- Two changes before one step arrive as one message. A put of the text an entry already holds announces nothing, because the host compares hashes. So a repeated write is free.
- An older text stays in the history: the agent reads the new one as superseding it. Removal works the same way, so `clearPinned` needs no fallback. Removing a key that is absent, or removing one twice, adds nothing.
- An empty string is not a removal. The key stays, listed with `""`.
- The host escapes the text: the agent reads `<`, `>` and `&` as entities, until a compaction moves the entry into the system prompt.
- A key must match `^[a-z0-9][a-z0-9._-]*$`, so `omh.plan` and `omh.card` qualify. A value is limited to 262,144 bytes of JSON: `Instruction entry value is 262147 bytes; the limit is 262144 bytes`.

**Compaction.** The entries announced before a compaction move into the system prompt, after the environment block, unescaped. Changes after it are announced as updates again:

```text
system[2] … </env>

<context key="omh.card">
CARD-BEFORE-COMPACTION
</context>

<context key="omh.plan">
PLAN-BEFORE-COMPACTION
</context>
```

The system prompt then stays fixed until the next compaction, and a later change only appends, so a pinned entry never breaks the cached prefix. One quirk: an entry removed after its last announcement but before the compaction is written into the new system prompt, and the first request after the compaction then says it no longer applies.

**Revert.** The entries stayed through a revert to turn 3, to turn 2 and to the prompt that wrote the plan. They are session state, not part of the reverted messages. A revert to before the update message itself makes the host announce the entry again at the next step.

**Fork.** A full fork and a fork `before` a message both copied the entries, which `session.forked` lists: `"instructionEntries":[{"key":"omh.plan","value":"PLAN-IN-PARENT","removed":false}]`. The fork's first request adds a `<fork-notice>` message, and its usage totals start at zero.

**Where to write the plan.** An entry written in the `prompt` hook reaches the agent in the same request, announced before that prompt.

## 2. The `compaction` hook

`ctx.session.hook("compaction", …)` receives the summary request, before the host sends it: `sessionID`, `model`, `system`, `messages`, `options`, `agent` and `tools`. It fires before `session.compaction.started`, once per attempt at the summary. When a summary misses the host's template, the host retries once, with _"The previous response did not fill in the required summary template…"_, and the hook fires again.

- An entry written inside the hook succeeded. The first request after the compaction carried it right after the summary, which arrives as a user message:

  ```text
  [0] user: text(<conversation-checkpoint> The following is a summary and serialized record of earlier conversation. …
            <summary> ## Objective …) | text(<system-update> &lt;context key="omh.card"&gt; CARD-WRITTEN-IN-COMPACTION-HOOK …)
  ```

- The next compaction keeps the card the agent read last. With the hook writing `CARD-1`, then `CARD-2` at the second compaction, the request after it held `CARD-1` in the system prompt and `CARD-2` right after the summary, as an update: _"The context under "omh.card" changed and supersedes the previous value"_. So from the second compaction on, the agent reads two cards, the newer one last.
- A system block the hook appended reached the summary request, so the hook can steer the summary. OMH does not need to.
- The host's summary runs either way: the hook is not a replacement. `compaction.keep.tokens` is a config key, not a field of the hook.
- A throw fails the compaction. A manual one ends in `compaction.failed`, then `execution.failed`, and the session carries on uncompacted. A failed automatic compaction, here one whose summary missed the template twice, fails the run that needed it.
- The summary request's usage counts in the session's totals.

## 3. The `context` hook

`ctx.session.hook("context", …)` receives every model request in the host's own message format, and the host sends what the hook leaves. Simplified:

```jsonc
{ "id": "msg_…", "role": "user", "content": [{ "type": "text", "text": "T1 go" }] }
{ "id": "msg_…", "role": "assistant", "content": [
  { "type": "reasoning", "text": "Think about listing.", "providerMetadata": { "signature": "…" } },
  { "type": "tool-call", "id": "toolu_…", "name": "shell", "input": { "command": "seq 1 700" } } ] }
{ "role": "tool", "content": [{ "type": "tool-result", "id": "toolu_…", "name": "shell",
  "result": { "type": "text", "value": "1\n2\n…" } }] }
{ "role": "system", "content": "…" } // an entry update, before it becomes a <system-update> user message
```

A tool message has no `id`, and an entry update is a `system` message. Neither is a user turn.

**A change reaches that request only.** The probe replaced a tool output and dropped the reasoning. The provider saw `tool_result(27 chars: [REWRITTEN BY CONTEXT HOOK])` and no thinking block, in that request and the next. `session.context` still held the reasoning and the full output. So a mask is applied again on every request, and it has to produce the same bytes each time.

**Requests end on a tool output mid-run.** In the 40-turn runs, 40 of the 80 requests ended on a tool result, and the other 40 on the user's prompt. In the run of 80 steps, every request but the first ended on a tool result.

**The request a step limit forces ends on the assistant.** With `agents.build.steps` set to 3, the host sent the third request with `tool_choice: none` and its own assistant text last: _"CRITICAL - MAXIMUM STEPS REACHED … Tools are disabled until next user input. Respond with text"_. The stub refused it the way Claude 4.6 and later refuse a prefill, and the run failed with `provider.invalid-request`. So on a Claude model a step limit fails the run instead of ending it, whatever OMH does.

**What breaks a request:**

- A throw fails the run at once, with `execution.failed`, before any request is sent. The hook has no veto: a throw is a failure, not a refusal.
- Dropping the user's prompt left the request ending on the assistant. The host sent it as it was, and the stub refused it the way Claude 4.6 and later do. The run failed with `provider.invalid-request`, and nothing repaired it.
- Dropping a tool output made the host put `Tool result missing` in its place. The request stayed valid, but the agent loses what a mask would have told it.

**Two rules the provider checks**, from Anthropic's documentation. A thinking block carries the provider's signature, so a changed one is rejected. And the most recent Claude models (Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.1 or later) bind each thinking block to the system prompt, the tools and every message before it, as they were when the block was written. Replacing an earlier tool output invalidates every thinking block after it. Each block also records the one before it, so removing a block while an older one stays invalidates the blocks after it. Depending on the model, account and platform, the request is then refused, or the model reads thinking written for another history. Removing a leading run of thinking blocks, oldest first, is safe, and so is removing a trailing run or all of them. The port allows only the leading run: an agent in the middle of a tool round should get its latest thinking back. The stub cannot check signatures, so the binding check applies the second rule to the requests as sent (section 4), and following it costs the cache nothing.

## 4. The prompt cache

Each scenario ran 40 turns of two requests: the agent thinks and lists 700 numbers (about 2,700 characters of output), then answers. The host placed its four breakpoints as it does for Anthropic models: on the tools, on two system blocks and on the last message. The modes start from the rule #24 first specified, in user turns: a boundary that moves every 20 turns, the output and reasoning of each turn at or below it masked or dropped (the age rule), on requests that end on the user's prompt. #24 now counts steps and follows this note. The modes:

| Mode                                             | Prompt tokens | Cache reads | Cache writes |    Cost |
| ------------------------------------------------ | ------------: | ----------: | -----------: | ------: |
| No masking                                       |     1,926,505 |       97.8% |       43,048 | $0.7425 |
| Every 20 turns, the age rule                     |     1,532,737 |       95.8% |       63,806 | $0.6960 |
| Every 20 turns, reasoning to batch start         |     1,523,687 |       95.8% |       63,361 | $0.6918 |
| Every 20 turns, only requests ending on the user |     1,730,101 |       95.3% |       81,894 | $0.8176 |
| Boundary moves every turn                        |     1,130,317 |       69.8% |      341,860 | $1.5346 |
| Every 20 turns, OpenAI format                    |     1,527,955 |       95.6% |            — | $0.6563 |

The costs are the host's own, from the model's configured price. With the boundary moving every 20 turns, the masked prefix stays byte-identical between moves. The cache misses fall on the first request of turns 20 and 40 only, where the read falls back to the system prompt:

```text
turn 19 req 37 last=user/text        total= 22198 read= 22172 write=   26 share= 99.9%
turn 19 req 38 last=user/tool_result total= 23121 read= 22198 write=  923 share= 96.0%
turn 20 req 39 last=user/text        total= 14583 read=  5109 write= 9474 share= 35.0%
turn 20 req 40 last=user/tool_result total= 15506 read= 14583 write=  923 share= 94.0%
turn 21 req 41 last=user/text        total= 15532 read= 15506 write=   26 share= 99.8%
…
turn 40 req 79 last=user/text        total= 16443 read=  5109 write=11334 share= 31.1%
```

Every other request reads all but what the last step added. Moving the boundary every turn misses on the first request of every turn from turn 11 on, at 31% to 37%, and doubles the cost.

**Masking only requests that end on the user's prompt**, as #24 first specified, costs more than no masking at all. The tool-result request of each turn goes out unmasked and the next prompt goes out masked, so the two prefixes alternate, and each request writes the step the other one skipped:

```text
turn 20 req 40 last=user/tool_result total= 24075 read= 23126 write=  949 share= 96.1%
turn 21 req 41 last=user/text        total= 15537 read= 14588 write=  949 share= 93.9%
turn 21 req 42 last=user/tool_result total= 25024 read= 24075 write=  949 share= 96.2%
```

**Reasoning to batch start** drops every thinking block from the turns before the latest move, which is the oldest-first rule from section 3. It drops more reasoning than the age rule (19 blocks at turn 20 instead of 10), but only when the boundary moves, so its cache profile matches.

The simulation keeps entries forever, where Anthropic's expire 5 minutes after their last use, by default. A turn that waits longer than that pays one more write, masked or not. Its token counts follow the stub's, not a tokenizer's, so the absolute numbers differ on a real model.

**On a real model**, the mode with reasoning to batch start ran once, on Claude Sonnet 4.6. Each turn listed 200 numbers (692 characters) rather than 700, to keep the run near 1.8M tokens, so the mask took outputs of 500 characters or more. OpenCode's system prompt and tools came to 10,714 tokens. The integration's model has no configured cost, so the host reported $0, and the cost below is priced at Sonnet 4.6's list prices:

| Run                                                  | Prompt tokens | Cache reads | Cache writes |    Cost |
| ---------------------------------------------------- | ------------: | ----------: | -----------: | ------: |
| Sonnet 4.6, every 20 turns, reasoning to batch start |     1,770,488 |       97.3% |       48,205 | $0.7538 |

The misses fell where the simulation put them, and nowhere else. Each read fell back to the system prompt and tools, and the next request read everything again:

```text
turn 19 req 37 tool-calls total= 22079 read= 22027 write=   49 share= 99.8%
turn 19 req 38 stop       total= 22613 read= 22076 write=  536 share= 97.6%
turn 20 req 39 tool-calls total= 20844 read= 10714 write=10127 share= 51.4%
turn 20 req 40 stop       total= 21350 read= 20841 write=  508 share= 97.6%
…
turn 40 req 79 tool-calls total= 24771 read= 10714 write=14054 share= 43.3%
turn 40 req 80 stop       total= 25277 read= 24768 write=  508 share= 98.0%
```

Reads make up more of the total than in the simulation, because the system prompt is twice the stub's and each turn adds less.

**Through this integration, a move also forks Claude Code's session.** Claude Code keeps its own session and sends only the messages it has not seen. When the mask changed turn 1, it forked its session after the first prompt and replayed the rest of the history as one user message, a `<conversation-checkpoint>` of text: tool calls and outputs as tagged text, and no thinking blocks. The model still ran each turn as asked, and the cache paid the one miss the documented rules predict. Because a replay like this sends none of the earlier thinking, the reasoning rule makes no difference on this integration, but it does on the Messages API.

**One prompt, many steps.** A Conductor's build is one prompt and many steps, not one step per prompt, so one run on the stub sent one prompt and 80 steps, each thinking and listing 700 numbers. The costs are the input side alone, computed from the stub's counts, at Sonnet 4.6's prices and at Opus 5.5's:

| One prompt, 80 steps                     | Prompt tokens | Cache reads | Cache writes | Last request | Sonnet 4.6 | Opus 5.5 |
| ---------------------------------------- | ------------: | ----------: | -----------: | -----------: | ---------: | -------: |
| No masking                               |     3,404,475 |       97.7% |       78,950 |       78,950 |    $1.2937 |  $1.0599 |
| Every 20 user turns, the age rule        |     3,404,556 |       97.7% |       78,951 |       78,951 |    $1.2937 |  $1.0599 |
| Every 20 steps, reasoning to batch start |     1,788,586 |       93.2% |      121,911 |       18,781 |    $0.9572 |  $0.9429 |
| Every 20 steps, reasoning kept           |     1,850,748 |       93.1% |      126,913 |       20,783 |    $0.9931 |  $0.9793 |

The last request held one user message, so a boundary counted in user turns never moved and masked nothing. Counted in steps, with the boundary 10 steps behind the batch start, it moved at steps 20, 40, 60 and 80. Each move missed the cache once, falling back to the system prompt as a move counted in turns does, and every other request read all but the step it added:

```text
req 20 step 19 total= 22648 read= 21725 write=   923 share= 95.9%
req 21 step 20 total= 14761 read=  5108 write=  9653 share= 34.6%
req 22 step 21 total= 15684 read= 14761 write=   923 share= 94.1%
…
req 81 step 80 total= 18781 read=  5108 write= 13673 share= 27.2%
```

**The binding check** ran on every request of the runs above and of the 40-turn runs:

| Run                                                | Thinking blocks kept | Invalid | Requests with one |
| -------------------------------------------------- | -------------------: | ------: | ----------------: |
| 40 turns, no masking                               |                1,600 |       0 |           0 of 80 |
| 40 turns, the age rule                             |                1,140 |     378 |          42 of 80 |
| 40 turns, reasoning to batch start                 |                  762 |       0 |           0 of 80 |
| 80 steps, no masking                               |                3,240 |       0 |           0 of 81 |
| 80 steps, every 20 steps, reasoning to batch start |                  760 |       0 |           0 of 81 |
| 80 steps, every 20 steps, reasoning kept           |                3,240 |   2,419 |          61 of 81 |

Under the age rule, the thinking of turns 11 to 19 stays after the move at turn 20, though the outputs of turns 1 to 10 before it changed. Dropping every block written before the move leaves none invalid.

**At current prices** a cache read costs 0.05 of an input token on Opus 5.5 and Sonnet 5.5, against 0.1 on Sonnet 4.6, while a write still costs 1.25. Priced from the same counts, the 40-turn batched mask costs more than no masking on Opus 5.5 ($0.6089 against $0.5919), and the 80-step one costs less ($0.9429 against $1.0599). A move rewrites the whole history once, so masking pays for itself only where old output makes up most of each request. What it always buys is size: 21% fewer prompt tokens over 40 turns, 47% over 80 steps, and a last request 76% smaller, which puts the next compaction off.

## 5. `session.usage.updated`

The host emits `session.step.ended` at the end of each step, with that step's tokens and cost, then `session.usage.updated` with the session's totals:

```text
+546 session.step.ended    {"finish":"tool-calls","cost":0.01939875,"tokens":{"input":0,"output":13,"reasoning":0,"cache":{"read":0,"write":5121}}}
+547 session.usage.updated {"cost":0.01939875,"tokens":{"input":0,"output":13,"reasoning":0,"cache":{"read":0,"write":5121}}}
```

- One step is one model request, so a report follows each request. A compaction's summary request reports too, with no step event before it.
- Each report holds running totals, and a fork's start at zero.
- An interrupted request never reports (section 6).
- The five token fields are disjoint, and their sum is the total. `cost` is always a number. The host prices each step from the model's configured `cost`, so an unpriced model reports `0`.

How each provider's usage maps onto the host's fields, from the stub's replies and the host's step events:

| Provider reports                                            | Host field           | `UsageUpdate` field |
| ----------------------------------------------------------- | -------------------- | ------------------- |
| Anthropic `input_tokens`, OpenAI prompt − cached            | `tokens.input`       | `input`             |
| Anthropic `cache_creation_input_tokens`                     | `tokens.cache.write` | `input`             |
| Anthropic `cache_read_input_tokens`, OpenAI `cached_tokens` | `tokens.cache.read`  | `cacheRead`         |
| OpenAI completion − reasoning, Anthropic `output_tokens`    | `tokens.output`      | `output`            |
| OpenAI `reasoning_tokens`                                   | `tokens.reasoning`   | `output`            |
| the host's price                                            | `cost`               | `usd`               |

An OpenAI request with 5,164 prompt tokens, none cached, and 23 completion tokens of which 8 reasoning became `{"input":5164,"output":15,"reasoning":8}`, priced at $0.015837. Reasoning is billed at the output rate. Anthropic counts thinking inside `output_tokens`, so `reasoning` stays 0 through the `anthropic-compatible` package. The `claude-agent` integration splits it out instead: a request that Claude Code recorded with 98 output tokens reported `output` 63 and `reasoning` 35. `UsageUpdate.output` adds the two, which is right either way.

## 6. `session.interrupt`

`ctx.session.interrupt({ sessionID })` returns `{ interrupted: true }` when it stopped a run and `{ interrupted: false }` otherwise. It takes no reason, and the run ends in `session.execution.interrupted` with `{"reason":"user"}`, whoever called it.

**During a model call**, while the stub waited 5 s before answering:

```text
+  69 context                         messages 1, last user
+1132 rpc.interrupt                   {"interrupted":true}
+1169 session.execution.interrupted   {"reason":"user"}
+2689 rpc.interrupt                   {"interrupted":false}        (idle)
```

No step ended and no usage was reported for that request, though a provider may still bill it. The next request held `T1 go`, then `T2 go`: the half-written reply was gone.

**During a tool**, a `sleep 20`: the host killed it within 15 ms, reported `session.tool.failed`, then the usage of the step that called it. The next request answered the call with the error, so no tool call was left without a result:

```text
[1] assistant: thinking(Wait a bit., sig=yes) | tool_use(shell {"command":"sleep 20; echo SLEPT"})
[2] user: tool_result({"error":{"type":"tool.execution","message":"[no output; …"}})
[3] user: text(T2 go)
```

**From the usage handler**, the budget's case: the first step's tools had already run when its report came, and the next request had already started:

```text
+523 session.tool.success           seq 1 50
+545 context                        messages 3, last tool        ← the second request starts
+546 session.step.ended             first step
+547 session.usage.updated          {"cost":0.01939875,…}
+548 budget.interrupt               {"interrupted":true}
+550 session.execution.interrupted  {"reason":"user"}
```

The second request was dropped and never reported. So a stop from the usage handler lands one request late. It cannot stop the tools of the step that crossed the limit, and the request it cuts off never shows in the totals.

In all three cases no idle hook fired for the interrupted run, and the user's next prompt ran normally. The `context` hook cannot stop a run without failing it, and a `compaction` hook throw fails the compaction. So the interrupt is the one clean stop, as #26 assumed.

## What OMH does with context and budget

- **Pins**: the plan goes in `omh.plan` when it is approved (#30), and the card in `omh.card` at each compaction (#25). Both are cleared when the quest ends (#15). A repeated write is free, and the agent reads each change at its next step. Until a compaction, the old text stays in its history, marked as superseded or no longer applying. From the second compaction on, the system prompt holds the card the agent read last, and the new card supersedes it.
- **Masking** (#24): the mask counts age in model responses (steps), because one prompt can run hundreds of them. It runs on every request, mid-run ones included, and reads nothing but the request, so the same history always gives the same bytes. It replaces old read and shell output, and drops thinking blocks oldest first, up to the step where the boundary last moved, so the request stays valid on models that bind reasoning to its history. It changes nothing else: no thinking block, no message, and no other tool's output, such as a skill's instructions or the user's answer to a question.
- **Budget** (#26): it books the difference between running totals, one report per request. At 100% it calls `interrupt`, which stops the run one request late, and asks the user. It posts no notice, since a notice after an interrupt starts a new run (#6).

## Changes to `HostPort`

| Change                                                                                                                                                                                   | Why                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `clearPinned` removes the entry. The empty-text fallback is gone                                                                                                                         | `instructions.entry.remove` works, and the agent reads that the entry no longer applies (section 1).                                                                                                                                 |
| The contracts of `setPinned`, `clearPinned` and `PIN` say when the agent reads a change, that the same text does nothing, that revert and fork keep entries, and what a compaction keeps | Measured in sections 1 and 2. #25 and #30 write rarely and repeat safely on that basis.                                                                                                                                              |
| `ContextEntry.step` replaces `turn`: how many model responses the request holds up to the entry                                                                                          | One prompt that runs 80 steps holds one user turn, so an age in turns never grows (section 4).                                                                                                                                       |
| `ToolKind` gains `read`, a call that only reads or searches, and a tool entry carries its call's kind as `callKind`                                                                      | A mask may stub only an output whose call is safe to repeat, and core names no host tool (rule 1).                                                                                                                                   |
| `ModelRequest`: a handler may replace a tool entry's output and drop reasoning, oldest first. The fake throws on anything else                                                           | A dropped prompt leaves a request Claude refuses, a dropped output reads as missing, a changed thinking block breaks its signature, one dropped from the middle breaks those after it, and no feature changes a message (section 3). |
| `ModelRequest` and `onContext` say where a request ends, that the host keeps its history, and that the same history must give the same result                                            | Section 3. #24 masks every request and reapplies the mask each time.                                                                                                                                                                 |
| `onCompaction` says that it runs before each attempt at the summary, which runs either way                                                                                               | Section 2. #25 writes the card there, repeat-safe.                                                                                                                                                                                   |
| `UsageUpdate.usd` is required, and 0 for a model with no configured cost                                                                                                                 | The host always reports cost (section 5).                                                                                                                                                                                            |
| `onUsage` says that a report follows each request, a compaction's included, but not an interrupted one                                                                                   | Section 5. #26 samples the context size per report.                                                                                                                                                                                  |
| `interrupt(session)` takes no `reason`, and says what it stops                                                                                                                           | The host takes none, and reports `user` whoever calls it (section 6). The budget's trace row carries the reason.                                                                                                                     |

## Notes for later issues

- **#9, the adapter**:
  - `setPinned` is `instructions.entry.put` with the text as the value, and `clearPinned` is `instructions.entry.remove`. Both work from the plugin's context for any session.
  - `onContext`: translate `user` and `assistant` text, `reasoning`, and `tool-result` parts into entries, and leave `system` messages and every other part as they are. An entry's `step` counts the assistant messages up to it, and a tool message belongs to the assistant message before it, so the count starts again after a compaction. A tool message has no `id`, so build a tool entry's `id` and `callId` from the assistant message that holds the call, as #5's call ids do.
  - The vocabulary map gains `read`: `read`, `glob`, `grep`, `webfetch` and `websearch` only read, and repeating one brings its output back. `question`, `skill`, `subagent` and `execute` stay `other`. A tool entry's `callKind` comes from the same map.
  - Write back only a tool part's output and the reasoning parts a handler dropped.
  - Catch a throw from an `onContext` handler and send the request unchanged, since a throw fails the run. Catch one from `onCompaction` too, since it fails the compaction.
  - `onUsage` reads `session.usage.updated`, not `session.step.ended`: `input` is `tokens.input + tokens.cache.write`, `output` is `tokens.output + tokens.reasoning`, `cacheRead` is `tokens.cache.read`, and `usd` is `cost`.
  - `interrupt` is `session.interrupt({ sessionID })`, and its `interrupted` flag can be ignored.
- **#15**: clearing both pins at the quest's end works, and clearing an absent key does nothing. The agent reads that each entry no longer applies, and the text leaves its context at the first compaction after that.
- **#24**:
  - Count age in steps, not user turns: in one prompt of 80 steps a boundary counted in turns never moved (section 4). Rename the options #10 shipped, `mask.minAgeTurns` and `mask.batchTurns`, to `mask.minAgeSteps` and `mask.batchSteps`, with the same defaults, 10 and 20.
  - Mask only output whose `callKind` is `read` or `shell`. A read's stub can say to run the call again; a shell line's must say the command already ran, so the agent repeats it only where that is safe. Every other output stays whole: a skill's body is followed for the rest of the session, and a question's output is the user's own answer.
  - Read nothing but the request and the config. Drop the "latest receipt" exception: a new receipt would unmask the old one in the middle of a batch, which breaks the cache and every thinking block after it. The `red` notice already carries the check's tail (#21), and notices are never masked. Pinned entries never reach `onContext` as entries, and user messages are never written back, so both items on the never-masked list hold without code.
  - Drop the invariant that the result ends on a user message: mask every request, mid-run ones included. Masking only requests that end on the user cost 10% more than not masking (section 4). The port's write-back rules keep the request's last entry, so the result always ends where the host built it.
  - Drop every thinking block of a step up to and including `floor(now / batchSteps) * batchSteps`, where `now` is the request's last step: that step's thinking was written by the request before the move. On Opus 5.5, Sonnet 5.5, Haiku 5.5 and Fable 5.1 or later, a block written before an earlier output was masked is invalid. The binding check found none left this way, the cache costs the same, and the age rule left 378 (section 4).
  - #24's cache criterion held in its first form, identical across turns 21–39 and changed at turn 40, in the simulation and on Sonnet 4.6, and in its step form over 80 steps. Measure the ≥ 40% cut on one long prompt as well as on many short ones.
  - On cached Claude models the mask buys size more than money: priced at Opus 5.5's rates, the 40-turn mask cost 3% more than none and the 80-step one 11% less (section 4). Judge it by the request size, as its criterion does, not by the halved cost its Context cites.
  - On the `claude-agent` integration, each move also makes Claude Code fork and replay the history as text, one more reason to move the boundary rarely.
- **#25**: writing the card in `onCompaction` works, repeat-safe across the host's retry. It reaches the agent right after the summary. From the second compaction on, the system prompt holds the card the agent read last, and the new one supersedes it: two cards, so keep the 8,000-character cap. A write never breaks the cache, since a change only appends; the reason to write rarely is the context each write adds.
- **#26**:
  - A report follows each request, so the per-report difference in `input + cacheRead` is one request's prompt: the context size. Compaction requests report too.
  - `usd` is always present, and 0 on a model with no configured cost, where a cost limit never trips but a token limit does.
  - The interrupt lands one request late: the step's tools have run, and the request in flight is cut off unreported.
  - Call `host.interrupt(session)` with no reason, and put the reason in the trace row.
  - No idle stop follows, so the user's answer to the budget question arrives as their next prompt or through `ask`. Post no notice after the interrupt: it starts a new run (#6).
  - The budget is the run's cap, not the host's step limit: on a Claude model, the request a step limit forces is refused and the run fails (section 3).
- **#30**: pinning the plan in `onUserPrompt` at approval reaches the agent with that prompt. Re-pinning unchanged text announces nothing. The agent reads `<`, `>` and `&` as entities until a compaction, so the plan stays Markdown, with no raw tags.

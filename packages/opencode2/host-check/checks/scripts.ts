// What a Code Mode script may call.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { UserPrompt } from "@omh/core";
import { kindOf } from "../../src/vocabulary";
import { type Check, expect } from "../check";
import { prompt, stopOf } from "../drive";
import { PROBE } from "../probe";
import { AUTOMATION, script } from "../replies";
import { callOf, firstWithTools, isFrom, only, rows, toolOutputs, withTools } from "../seen";

export const SCRIPTS: readonly Check[] = [
  {
    name: "onToolBefore: an automation call from a Code Mode script is a schedule call, and refusing it stops the automation (#5, #23)",
    run: async (env) => {
      // In the default agent's session, where the project allows everything, so no rule stops it.
      const { session, since } = await prompt(env, "check:schedule", [
        script(`return await ${AUTOMATION};`),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const call = callOf(
        only(env, "toolBefore", session, since, (r) => callOf(r).kind === "schedule")
      );
      const agent = (only(env, "prompt", session, since, () => true).prompt as { agent: string })
        .agent;
      expect(call.tool === "automation_create", `the schedule call is ${call.tool}`);
      expect(call.agent === agent, `the schedule call's agent is ${call.agent}, not ${agent}`);
      expect(
        toolOutputs(env.model.requests("check:schedule")).some((o) =>
          o.includes(PROBE.scheduleRefusal)
        ),
        "the agent never read the refusal"
      );
      const created = await env.client.experimental.automation.list();
      expect(created.length === 0, "the host created the refused automation");
    },
  },
  {
    name: "onToolBefore: a Code Mode script that starts a session or prompts one makes session calls, and refusing them stops both",
    run: async (env) => {
      const other = await env.session();
      const create = `tools.opencode.session.create({ prompt: "${PROBE.elsewhere}" })`;
      const send = `tools.opencode.session.prompt({ sessionID: "${other}", text: "${PROBE.elsewhere}" })`;
      const { session, since } = await prompt(env, "check:sessions", [
        script(`return await ${create};`),
        script(`return await ${send};`),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const outputs = toolOutputs(env.model.requests("check:sessions"));
      // OpenCode 2.5 has neither tool, unless the user turns an experiment on.
      const stopped = (o: string) =>
        o.includes(PROBE.sessionRefusal) || o.includes("Unknown tool 'opencode.session.");
      expect(
        outputs.length > 0 && outputs.every(stopped),
        `a script reached another session: ${outputs.find((o) => !stopped(o))}`
      );
      const reached = env
        .rows()
        .some((r) => r.event === "prompt" && (r.prompt as UserPrompt).text === PROBE.elsewhere);
      expect(!reached, "another session got the refused prompt");
    },
  },
  {
    // No tool hook sees a request, so OMH reads it from the permission that the host asks for it.
    name: "onToolBefore: a Code Mode script's request to OpenCode's own API is a session or a schedule call where it changes one, and refusing it stops it",
    run: async (env) => {
      if (!isFrom(env, [2, 7, 0])) return;
      const other = await env.session("plan");
      const { session, since } = await prompt(env, "check:api", [
        script(`
          const ask = async (method, path, body) => {
            const init = { method, ...(body ? { body: JSON.stringify(body) } : {}) };
            try { return (await fetch("opencode:///api/" + path, init)).status; }
            catch (error) { return String(error); }
          };
          return [
            await ask("GET", "session"),
            await ask("POST", "session", { agent: "build" }),
            await ask("POST", "session/${other}/agent", { agent: "build" }),
            await ask("POST", "experimental/automation", {
              name: "probe", sessionID: "${other}", trigger: { type: "at", at: "in 1 hour" },
              action: { type: "shell", command: "echo probe" },
            }),
          ].join("; ");`),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const [output = ""] = toolOutputs(withTools(env, "check:api").slice(-1));
      const refused = (reason: string) => `Error: ${reason}`;
      const { sessionRefusal, scheduleRefusal } = PROBE;
      const expected = [200, ...[sessionRefusal, sessionRefusal, scheduleRefusal].map(refused)];
      expect(output.trim() === expected.join("; "), `the script read ${output}`);
      const { agent } = await env.client.session.get({ sessionID: other });
      expect(agent === "plan", `the script switched another session to ${agent}`);
      const ids = rows(env, "toolBefore", session, since).map((r) => callOf(r).id);
      expect(new Set(ids).size === 4, `the script and its requests have the ids ${ids.join()}`);
    },
  },
  {
    // Since 2.6.0 a script can call the plain tools too, which the host lists only for the model.
    name: "onToolBefore, onToolAfter: a shell call in a Code Mode script is a shell call of the script's step, refused or reported like any other (#163)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:script-shell", [
        script(`return await tools.shell({ command: "echo ${PROBE.refuseMarker}" });`),
        script(
          `return await Promise.all([3, 4].map((n) => tools.shell({ command: "exit " + n })));`
        ),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const outputs = toolOutputs(env.model.requests("check:script-shell"));
      // OpenCode 2.5 gives a script no plain tool.
      if (outputs.length > 0 && outputs.every((o) => o.includes("Unknown tool 'shell'"))) return;
      expect(
        outputs.some((o) => o.includes(PROBE.refusal)),
        "the script never read the refusal"
      );
      const ran = rows(env, "toolAfter", session, since).filter((r) => callOf(r).kind === "shell");
      const exits = ran.map((r) => (r.result as { exitCode: unknown }).exitCode).sort();
      expect(exits.join() === "3,4", `the script's shell calls reported ${exits.join()}`);
      expect(new Set(ran.map((r) => callOf(r).id)).size === 2, "two calls of a script share an id");
      const steps = rows(env, "toolBefore", session, since).map((r) => callOf(r).step);
      const [whole, ...inside] = steps.slice(-3);
      expect(
        inside.length === 2 && inside.every((step) => step === whole),
        `a script of step ${whole} made calls of the steps ${inside.join()}`
      );
    },
  },
  {
    // So OMH takes a script for no work of its own: the calls it makes are reported one by one.
    name: "onToolBefore: a Code Mode script reaches no file by itself, only through the calls it makes (#163)",
    run: async (env) => {
      const file = join(env.root, "by-a-script.txt");
      const args = `${JSON.stringify(file)}, "x"`;
      const { session, since } = await prompt(env, "check:script-files", [
        script(`const fs = await import("node:fs"); fs.writeFileSync(${args}); return "wrote";`),
        script(`require("node:fs").writeFileSync(${args}); return "wrote";`),
        script(`await Bun.write(${args}); return "wrote";`),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const outputs = toolOutputs(env.model.requests("check:script-files").slice(-1));
      expect(outputs.length === 3, `the agent read ${outputs.length} scripts' results, not 3`);
      expect(
        !existsSync(file) && !outputs.includes("wrote"),
        `a script wrote a file with no call: ${outputs.join(" | ")}`
      );
    },
  },
  {
    // A release that adds a way to hand work to another session or a later time fails here, before
    // the range widens to it: such a tool needs a kind that the Conductor is refused.
    name: "onToolBefore: OMH's map names every tool the host offers, to the model and to a Code Mode script (#5)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:tool-names", [
        script("return (await search({ limit: 500 })).items.map((item) => item.path);"),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const listed = toolOutputs(env.model.requests("check:tool-names"))
        .flatMap((output) => [...output.matchAll(/\btools\.([\w.]+)/g)])
        .map((match) => String(match[1]).replaceAll(".", "_"));
      expect(listed.includes("automation_create"), "the script listed no tools");
      const offered = new Set([...firstWithTools(env, "check:tool-names").tools, ...listed]);
      offered.delete(PROBE.readTool);
      const unknown = [...offered].filter((tool) => !kindOf(tool).known);
      expect(unknown.length === 0, `OMH's map does not name ${unknown.join(", ")}`);
    },
  },
];

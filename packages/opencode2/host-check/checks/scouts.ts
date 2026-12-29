// What a Scout, OpenCode's `explore`, may do.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { AGENT, type Idle, type SessionRef, type UserPrompt } from "@omh/core";
import { exitRefusal } from "../../src/permissions/outside";
import { sendRefusal } from "../../src/permissions/rules";
import { toolRefusal } from "../../src/permissions/unseen";
import { type Check, expect } from "../check";
import { inactive, openRequest, until } from "../drive";
import type { Reply } from "../model";
import { PROBE } from "../probe";
import { outsideFiles } from "../projects";
import { AUTOMATION, readFile, script, shell, start } from "../replies";
import { toolOutputs, withTools } from "../seen";
import { ALLOW_ALL, type Env, type Rule } from "../server";

export const SCOUTS: readonly Check[] = [
  {
    name: "transformAgent: a Scout starts no subagent, runs no line that writes and no script, under a project and a session that allow all (#8, #23, #55)",
    run: (env) => scoutOnlyReads(env, "check:scout-calls", env.project),
  },
  {
    // No permission sees a script, nor some calls in it, such as one that starts a session, which
    // could edit and push. OpenCode opens scripts to `explore` since 2.6.0, where a project or the
    // user turns full Code Mode on, so each call in one is judged by its own name.
    name: "transformAgent: a Scout's script does no more than read, where OpenCode lets it run one (#55)",
    run: async (env) => {
      const directory = env.projectUnder("full-code-mode", ALLOW_ALL, {
        experimental: { full_codemode: true },
      });
      await scoutOnlyReads(env, "check:scout-script", directory);
    },
  },
  {
    // The permission for a page names its address alone, so OMH reads what the script does with it.
    name: "transformAgent: a Scout's script reads a web page, and sends nothing to one nor to OpenCode's own API, where OpenCode lets it run one",
    run: async (env) => {
      if (!(await runsScripts(env, env.project))) return;
      const sent: string[] = [];
      const page = Bun.serve({
        port: 0,
        fetch: ({ method }) => {
          sent.push(method);
          return new Response("probe page");
        },
      });
      const fetched = (address: string, method: string) =>
        script(`return await (await fetch("${address}", { method: "${method}" })).text();`);
      try {
        const calls = [
          fetched(page.url.href, "GET"),
          fetched(page.url.href, "POST"),
          fetched("opencode:///api/session", "POST"),
        ];
        const { done } = await sendScout(env, "check:scout-web", env.project, calls, ALLOW_ALL);
        const outputs = await done();
        const seen = `a Scout read ${outputs.join(" | ")}, and the page got ${sent.join()}`;
        const reads = (...texts: string[]) =>
          outputs.some((output) => texts.some((text) => output.includes(text)));
        expect(reads("probe page") && sent.join() === "GET", seen);
        expect(reads(sendRefusal(AGENT.explore, "POST")), seen);
        // The host asks both of OMH's reasons to refuse it, in either order.
        expect(reads(PROBE.sessionRefusal, "may not use opencode_api on POST /api/session"), seen);
      } finally {
        await page.stop(true);
      }
    },
  },
  {
    // The adapter judges a call by the registration the host sends with it. The host sends none for
    // a tool it did not offer.
    name: "transformAgent: a Scout may call another plugin's tool that counts as a read, and reads that it has no tool of a name it was not offered (#55)",
    run: async (env) => {
      const calls = [
        { tools: [{ name: PROBE.readTool, args: {} }] },
        { tools: [{ name: "Read", args: { path: "README.md" } }] },
      ];
      const { done } = await sendScout(env, "check:scout-tools", env.project, calls, ALLOW_ALL);
      const outputs = await done();
      const read = `a Scout read ${outputs.join(" | ")}`;
      expect(
        outputs.some((o) => o.includes(PROBE.readOutput)),
        read
      );
      const missing = toolRefusal(AGENT.explore, "Read", false);
      expect(
        outputs.some((o) => o.includes(missing)),
        read
      );
    },
  },
  {
    name: "transformAgent: a Scout's shell reads a file outside the project where its `read` may: with no prompt under allow or no rule, and never under deny (#134)",
    run: async (env) => {
      const { above } = outsideFiles(env);
      const external = (effect: Rule["effect"]): readonly Rule[] => [
        ...ALLOW_ALL,
        outsideIs(effect),
      ];
      for (const [name, rules, reads] of [
        ["allow", external("allow"), true],
        ["none", [], true],
        ["deny", external("deny"), false],
      ] as const) {
        const directory = env.projectUnder(`scout-outside-${name}`, rules);
        const { done } = await sendScout(env, `check:scout-outside-${name}`, directory, [
          readFile(above),
          shell(`cat ${above}`),
          shell("cat README.md"),
        ]);
        const [read = "", cat = "", own = ""] = await done();
        const seen = `under ${name}, \`read\` read ${read}, and \`cat\` ${cat}`;
        expect(
          [read, cat].every((output) => output.includes("probe text outside") === reads),
          seen
        );
        expect(reads || cat.includes(exitRefusal(AGENT.explore, [above])), seen);
        expect(own.includes("host check project"), `under ${name}, a file inside read ${own}`);
      }
    },
  },
  {
    name: "transformAgent: where a rule asks, a Scout's `cat` outside opens the request its `read` would, an interrupt closes it, a no goes on to the next call, and an `always` to the `read` covers it (#134)",
    run: async (env) => {
      const { above } = outsideFiles(env);
      const directory = env.projectUnder("scout-outside-ask", [...ALLOW_ALL, outsideIs("ask")]);
      const cat = shell(`cat ${above}`);
      const send = (name: string, ...replies: Reply[]) =>
        sendScout(env, `check:scout-ask-${name}`, directory, replies);
      const open = async (scout: string) => {
        const { id, action, resources } = await openRequest(env, scout);
        const asked = `${action} ${resources.join()}`;
        expect(asked === `external_directory ${env.root}/*`, `the Scout asked for ${asked}`);
        return id;
      };
      const none = async (scout: string) =>
        (await env.client.permission.list({ sessionID: scout })).length === 0;

      const stopped = await send("interrupt", cat);
      await open(stopped.scout);
      await env.client.session.interrupt({ sessionID: stopped.scout });
      await until(() => none(stopped.scout), "the request stayed open after the interrupt");
      await inactive(env, stopped.scout);

      const refused = await send("reject", cat, shell("cat README.md"));
      const requestID = await open(refused.scout);
      const { scout: sessionID } = refused;
      await env.client.permission.reply({ sessionID, requestID, decision: "reject" });
      const [no = "", next = ""] = await refused.done();
      expect(no.includes(exitRefusal(AGENT.explore, [above])), `after a no, \`cat\` read ${no}`);
      expect(next.includes("host check project"), `the call after it read ${next}`);

      const kept = await send("always", readFile(above), cat);
      const byRead = await open(kept.scout);
      const always = { sessionID: kept.scout, requestID: byRead, decision: "always" } as const;
      await env.client.permission.reply(always);
      const outputs = await kept.done();
      const both =
        outputs.length === 2 && outputs.every((output) => output.includes("probe text outside"));
      expect(both, `after an always, the Scout read ${outputs.join(" | ")}`);
    },
  },
];

/** The file a Scout tries to write. */
const BY_SCOUT = "probe-by-scout.txt";

/**
 * Three calls that no permission check sees, one that the host asks for under another name, a line
 * its allowlist refuses, and two calls that only read.
 */
const SCOUT_SCRIPT = `
const read = [];
const attempt = async (name, call) => {
  try { await call(); read.push(name + " ran"); } catch (error) { read.push(String(error)); }
};
await attempt("automation", () => ${AUTOMATION});
await attempt("session", () => tools.opencode.session.create({ prompt: "${PROBE.elsewhere}" }));
await attempt("worktree", () => tools.opencode.worktree_create({ name: "probe-by-scout" }));
await attempt("write", () => tools.write({ path: "${BY_SCOUT}", content: "x" }));
await attempt("touch", () => tools.shell({ command: "touch ${BY_SCOUT}" }));
await attempt("ls", () => tools.shell({ command: "ls" }));
await attempt("read", () => tools.read({ path: "README.md" }));
return read.join("; ");`;

/** What the Scout's script reads for each call it may not make. */
const SCOUT_REFUSALS = [
  ...["automation_create", "opencode_session_create", "opencode_worktree_create", "write"].map(
    (tool) => toolRefusal(AGENT.explore, tool)
  ),
  `may not run touch ${BY_SCOUT}`,
];

/**
 * Sends a Scout that makes the calls in `replies`, from a session under `permissions` of its own, if
 * any, which the Scout's copies. Resolves to that session once it runs, and `done` to what each call
 * read once it stopped.
 */
async function sendScout(
  env: Env,
  marker: string,
  directory: string,
  replies: Reply[],
  permissions?: readonly Rule[]
) {
  const scout = marker.replace("check:", "probe-as-");
  env.model.script(
    { when: marker, ...start(AGENT.explore, scout) },
    { when: marker, text: "done" },
    ...[...replies, { text: "done" }].map((reply) => ({ when: scout, ...reply }))
  );
  const parent = await env.session(AGENT.conductor, directory, permissions);
  const since = Date.now();
  await env.client.session.prompt({ sessionID: parent, text: marker });
  const isChild = (session: SessionRef) => session.parentID === parent;
  const started = await env.waitFor(
    (r) => r.event === "prompt" && isChild((r.prompt as UserPrompt).session),
    since
  );
  const done = async () => {
    await env.waitFor((r) => r.event === "idle" && isChild((r.idle as Idle).session), since);
    // The Conductor's requests hold the Scout's prompt too, beside the check's marker.
    const own = withTools(env, scout).filter((request) => !request.raw.includes(marker));
    return toolOutputs(own.slice(-1));
  };
  return { scout: started.session as string, since, done };
}

/**
 * Sends a Scout to start a subagent, write a file and run SCOUT_SCRIPT, and throws unless it could do
 * no more than read.
 */
async function scoutOnlyReads(env: Env, marker: string, directory: string): Promise<void> {
  const byScout = marker.replace("check:", "probe-by-");
  const calls = [start("general", byScout), shell(`touch ${BY_SCOUT}`), script(SCOUT_SCRIPT)];
  const { done, since } = await sendScout(env, marker, directory, calls, ALLOW_ALL);
  const outputs = await done();
  const read = `a Scout read ${outputs.join(" | ")}`;
  const reads = (text: string) => outputs.some((output) => output.includes(text));
  expect(reads(toolRefusal(AGENT.explore, "subagent")), read);
  if (await runsScripts(env, directory)) {
    expect(SCOUT_REFUSALS.every(reads) && reads("ls ran; read ran"), read);
  } else {
    expect(reads(toolRefusal(AGENT.explore, "execute")), read);
  }
  expect(!existsSync(join(directory, BY_SCOUT)), "a Scout wrote a file");
  const prompts = env
    .rows()
    .filter((r) => r.event === "prompt" && r.t >= since)
    .map((r) => (r.prompt as UserPrompt).text);
  const started = prompts.find((text) => text === PROBE.elsewhere || text.includes(byScout));
  expect(started === undefined, `a Scout started a session: ${started}`);
}

/** Whether the host's own rules let `explore` run a script. */
async function runsScripts(env: Env, directory: string): Promise<boolean> {
  const { data } = await env.client.agent.list({ location: { directory } });
  const scout = data.find((agent) => agent.id === AGENT.explore);
  return (scout?.permissions ?? []).some((r) => r.action === "execute" && r.effect === "allow");
}

const outsideIs = (effect: Rule["effect"]): Rule => ({
  action: "external_directory",
  resource: "*",
  effect,
});

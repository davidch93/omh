// What a helper may do and what comes back: the read-only sessions of `createHelper`, on the Critic's rules.
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT } from "@omh/core";
import { CRITIC_PERMISSIONS } from "@omh/core/testing";
import { exitRefusal } from "../../src/permissions/outside";
import { type ModelRef, modelName, SUBMIT_TOOL } from "../../src/vocabulary";
import { type Check, expect } from "../check";
import { inactive, prompt, stopOf } from "../drive";
import type { Reply, Request } from "../model";
import { PROBE, type Row } from "../probe";
import { folder, outsideFiles } from "../projects";
import { readFile, shell } from "../replies";
import { callOf, firstWithTools, only, rows, toolOutputs, withTools } from "../seen";
import { ALLOW_ALL, type Env, type Rule } from "../server";

export const HELPERS: readonly Check[] = [
  {
    name: "onToolBefore, createHelper: a shell call held by a helper for longer than its own timeout still runs (#20)",
    run: async (env) => {
      const timeout = 500;
      const { session, since } = await prompt(env, "check:review", [
        {
          when: PROBE.helperPrompt,
          tools: [{ name: "submit", args: { verdict: "ship" } }],
          delayMs: PROBE.holdMs,
        },
        shell(`echo ${PROBE.reviewMarker}; exit 3`, { timeout }),
        { text: "done" },
      ]);
      await stopOf(env, session, since);
      const before = only(env, "toolBefore", session, since, (r) => callOf(r).kind === "shell");
      const helper = only(env, "helper", session, since);
      const after = only(env, "toolAfter", session, since, (r) => callOf(r).kind === "shell");
      const held = helper.t - before.t;
      expect(held > timeout, `the helper ran for ${held} ms, not past the ${timeout} ms timeout`);
      const result = JSON.stringify(helper.result);
      expect(
        result === '{"kind":"submitted","value":{"verdict":"ship"},"model":"probe/probe-model"}',
        `the helper ended ${result}`
      );
      const { exitCode } = after.result as { exitCode: unknown };
      expect(exitCode === 3, `the held call's exit code is ${exitCode}, not 3`);
      const requests = withTools(env, "check:review");
      expect(requests.length === 2, `the run took ${requests.length} requests, not 2`);
    },
  },
  {
    name: "createHelper: a read-only session answers through submit, unseen by its parent (#8)",
    run: async (env) => {
      const { session, since } = await prompt(env, "check:helper", [
        { when: PROBE.helperPrompt, tools: [{ name: "submit", args: { verdict: "ship" } }] },
        { text: "parent stop" },
      ]);
      const helper = await env.waitFor(
        (r) => r.event === "helper" && r.session === session,
        since,
        40_000
      );
      const result = JSON.stringify(helper.result);
      expect(
        result === '{"kind":"submitted","value":{"verdict":"ship"},"model":"probe/probe-model"}',
        `the helper ended ${result}`
      );
      const [first] = env.model.requests(PROBE.helperPrompt);
      const offered = first?.tools.join(",");
      const reading = ["glob", "grep", PROBE.readTool, "read", "submit"].join(",");
      expect(offered === reading, `the helper was offered ${offered}`);
      // A child session posts its last message into its parent, which then runs again (#8).
      await inactive(env, session);
      expect(rows(env, "idle", session, since).length === 1, "the helper's report woke its parent");
      const parent = env.model.requests("check:helper");
      expect(
        parent.length > 0 && parent.every((r) => !r.tools.includes("submit")),
        "the parent was offered submit"
      );
    },
  },
  {
    // Left to the host, a helper runs on the config's model, or on one that the host picks (#119).
    name: "createHelper: a helper runs on the model and level it is given, else on the one the config gives its agent, else on its parent's without its level, and its result says which (#119)",
    run: async (env) => {
      const first = { providerID: "probe", id: "probe-model" };
      const other = { providerID: "probe", id: PROBE.otherModel };
      const atLevel = { ...other, variant: PROBE.level };
      const ranOn = ({ model: id, raw }: Request) =>
        modelName({ ...first, id, variant: raw.includes(PROBE.level) ? PROBE.level : undefined });
      const helperOn = async (check: string, model: ModelRef) => {
        env.model.script(
          { when: PROBE.helperPrompt, tools: [{ name: "submit", args: { verdict: "ship" } }] },
          { when: check, text: "parent stop" }
        );
        const session = await env.session();
        await env.client.session.switchModel({ sessionID: session, model });
        const since = Date.now();
        await env.client.session.prompt({ sessionID: session, text: check });
        const isEnd = (r: Row) => r.event === "helper" && r.session === session;
        const { result } = await env.waitFor(isEnd, since, 40_000);
        const parent = ranOn(firstWithTools(env, check));
        expect(parent === modelName(model), `the parent ran on ${parent}, not ${modelName(model)}`);
        const request = env.model.requests(PROBE.helperPrompt).at(-1);
        const ran = request && ranOn(request);
        const { model: said } = result as { model?: string };
        expect(said === ran, `it ran on ${ran}, and its result says ${said}`);
        return ran;
      };
      const followed = await helperOn("check:helper-model", atLevel);
      expect(followed === modelName(other), `beside its parent it ran on ${followed}`);
      const own = await helperOn("check:helper-agent-model", first);
      expect(own === modelName(other), `with a model in the config it ran on ${own}`);
      const given = await helperOn("check:helper-level", first);
      expect(given === modelName(atLevel), `given a model and a level it ran on ${given}`);
    },
  },
  {
    // The host's check passes over what sets a variable, so only OMH's own reading stops these.
    name: "createHelper: a read-only helper's shell runs a plain line, and none that sets a variable (#82)",
    run: async (env) => {
      const written = join(env.project, "probe-by-helper.txt");
      const diff = "git diff --no-index README.md opencode.json";
      const refused = [
        `export GIT_EXTERNAL_DIFF='touch probe-by-helper.txt;'; ${diff}`,
        `ls $(export GIT_EXTERNAL_DIFF='touch probe-by-helper.txt;'; ${diff})`,
      ];
      const { plain, others } = await helperLines(env, "git log | cat; cd . && ls", refused);
      expect(plain.includes("README.md"), `the plain line read ${plain}`);
      const ran = others.filter((output) => !output.includes("OMH: "));
      expect(ran.length === 0, `a line was not refused: ${ran[0]}`);
      expect(!existsSync(written), "a read-only helper wrote a file");
    },
  },
  {
    name: "createHelper: a read-only helper's shell runs gh on the repo's own host, and on no other (#82)",
    run: async (env) => {
      const own = "issue view 3 --comments";
      const { others } = await helperLines(env, `gh ${own}`, [
        "gh issue view 1 -R 127.0.0.1:1/a/b",
        "gh issue view 1 -R git@127.0.0.1:a/b",
        "GH_HOST=127.0.0.1:1 gh issue view 1",
        "export GH_HOST=127.0.0.1:1; gh issue view 1 -R a/b",
        "H=127.0.0.1:1/a/b; gh issue view 1 -R $H",
      ]);
      expect(env.ghRuns().join() === own, `gh ran as ${JSON.stringify(env.ghRuns())}`);
      const silent = others.find((output) => !output.includes("OMH: "));
      expect(silent === undefined, `the helper never read why a line was refused: ${silent}`);
    },
  },
  {
    name: "createHelper: a read-only helper's shell leaves the project only by a link in it, as its `read` does, under a project that allows all, with no prompt (#134)",
    run: async (env) => {
      const { above, key } = outsideFiles(env);
      const directory = env.projectUnder("helper-inside", ALLOW_ALL);
      mkdirSync(join(directory, "docs"));
      symlinkSync(join(env.root, "home/.ssh"), join(directory, "docs/keys"));
      const stays = [
        "find . -name README.md",
        `rg "/etc|host check" README.md`,
        "rg -g '!node_modules/**' 'host check'",
        "grep -n 'host check' README.md /dev/null",
        "cd docs && head -1 ../README.md",
        `cd ${directory} && ls`,
      ];
      const byLink = [
        "cat docs/keys/id_probe",
        "cd docs/keys && cat id_probe",
        "cd docs && cat ../docs/keys/id_probe",
      ];
      const leaves: [string, string][] = [
        [`cat ${above}`, above],
        [`cat ${key}`, key],
        ["cat ~/.ssh/id_probe", "~/.ssh/id_probe"],
        ["rg probe- ~/.ssh", "~/.ssh"],
        ["cat docs/keys/../id_above", "docs/keys/../id_above"],
        ["cd docs/keys && cat ../id_above", "../id_above"],
      ];
      const lines = [...stays, ...leaves.map(([line]) => line), ...byLink];
      const outputs = await asHelper(env, directory, [
        ...lines.map((line) => shell(line)),
        readFile("docs/keys/id_probe"),
        readFile(above),
      ]);
      for (const [i, line] of stays.entries()) {
        const output = outputs[i] ?? "";
        expect(/README\.md|host check project/.test(output), `\`${line}\` read ${output}`);
      }
      for (const [i, [line, word]] of leaves.entries()) {
        const output = outputs[stays.length + i] ?? "";
        expect(output.includes(exitRefusal(AGENT.critic, [word])), `\`${line}\` read ${output}`);
      }
      const linked = outputs.slice(lines.length - byLink.length, -1);
      expect(
        linked.length === byLink.length + 1 && linked.every((text) => text.includes("probe-key")),
        `through a link, its shell and its \`read\` read ${linked.join(" | ")}`
      );
      const read = outputs.at(-1) ?? "";
      expect(
        read.includes("Permission denied: external_directory"),
        `its \`read\` outside read ${read}`
      );
    },
  },
  {
    name: "createHelper: what the user's rules deny is denied to a helper, and a rule that asks opens no request for it (#134)",
    run: async (env) => {
      const directory = env.projectUnder("helper-rules", [
        ...ALLOW_ALL,
        { action: "read", resource: "*.pem", effect: "deny" },
        { action: "shell", resource: "cat *.pem", effect: "deny" },
        { action: "shell", resource: "head *", effect: "ask" },
        { action: SUBMIT_TOOL, resource: "*", effect: "deny" },
      ]);
      writeFileSync(join(directory, "key.pem"), "probe-secret\n");
      const [read = "", cat = "", asked = "", own = ""] = await asHelper(env, directory, [
        readFile("key.pem"),
        shell("cat key.pem"),
        shell("head -1 README.md"),
        readFile("README.md"),
      ]);
      expect(read.includes("Permission denied: read"), `its \`read\` of key.pem read ${read}`);
      expect(cat.includes("Permission denied: shell"), `its \`cat key.pem\` read ${cat}`);
      expect(asked.includes("host check project"), `the line under "ask" read ${asked}`);
      expect(own.includes("host check project"), `its \`read\` of README.md read ${own}`);
    },
  },
  {
    name: "createHelper: the Critic opens no `.env` file but the example, with no rule of the user's and under a project that allows all, with no prompt (#159)",
    run: async (env) => {
      const files = [".env", ".env.local", ".env.example"];
      const refused = [
        readFile(".env"),
        readFile(".env.local"),
        shell("cat .env"),
        shell('cat ".env"'),
      ];
      const runs = [readFile(".env.example"), shell(String.raw`grep "process\.env" a.ts`)];
      for (const [name, rules] of Object.entries({ "env-default": [], "env-allowed": ALLOW_ALL })) {
        const directory = env.projectUnder(name, rules);
        for (const file of files) writeFileSync(join(directory, file), "probe-text\n");
        writeFileSync(join(directory, "a.ts"), "process.env.A; // probe-text\n");
        const outputs = await asHelper(env, directory, [...refused, ...runs]);
        const opened = outputs.map((output) => output.includes("probe-text"));
        const expected = [...refused.map(() => false), ...runs.map(() => true)];
        expect(opened.join() === expected.join(), `in ${name} it read ${outputs.join(" | ")}`);
      }
    },
  },
  {
    // When OpenCode changes its names, `CRITIC_PERMISSIONS` follows.
    name: "createHelper: the Critic may not `read` the files that OpenCode asks about by default, and no others (#159)",
    run: async (env) => {
      const rules = await env.buildRules(folder(env, "asks-home"), folder(env, "asks"), {});
      const named = (effect: Rule["effect"]) =>
        rules
          .filter((rule) => rule.action === "read" && rule.effect === effect)
          .map(({ resource }) => resource);
      const { deny, except } = CRITIC_PERMISSIONS.read;
      const [asked, allowed] = [named("ask"), named("allow")];
      expect(asked.sort().join() === [...deny].sort().join(), `OpenCode asks about ${asked}`);
      expect(
        except.every((name) => allowed.includes(name)),
        `OpenCode allows only ${allowed}`
      );
    },
  },
];

/** What a helper under the Critic's rules read back in the project for `line`, and for each of `refused`. */
async function helperLines(env: Env, line: string, refused: readonly string[]) {
  const lines = [line, ...refused].map((command) => shell(command));
  const [plain = "", ...others] = await asHelper(env, env.project, lines);
  return { plain, others };
}

/**
 * What a helper under the Critic's rules read back for each call in `replies`, once it has submitted:
 * one that waits for an answer never does.
 */
async function asHelper(env: Env, directory: string, replies: readonly Reply[]) {
  const submit = { tools: [{ name: "submit", args: { verdict: "ship" } }] };
  const own = [...replies, submit].map((reply) => ({ when: PROBE.criticPrompt, ...reply }));
  const { session, since } = await prompt(
    env,
    "check:helper-critic",
    [...own, { text: "parent stop" }],
    undefined,
    directory
  );
  const ended = (r: Row) => r.event === "helper" && r.session === session;
  const { result } = await env.waitFor(ended, since, 40_000);
  const { kind } = result as { kind: string };
  expect(kind === "submitted", `the helper ended as ${kind}`);
  const outputs = toolOutputs(withTools(env, PROBE.criticPrompt).slice(-1));
  expect(outputs.length === replies.length, `the helper read ${outputs.length} results`);
  return outputs;
}

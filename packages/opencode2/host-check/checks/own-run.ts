// OMH's own run of the project's check: its environment, its permission, and which command it is.
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { resourcesOf } from "../../src/exec";
import { type Check, expect } from "../check";
import {
  inactive,
  openRequest,
  prompt,
  promptConductor,
  stopOf,
  until,
  untilInInbox,
  untilRead,
} from "../drive";
import { checks, TOUCH, TOUCHED } from "../projects";
import { adds, shell } from "../replies";
import { callOf, only, outputOf, rows, toolOutputs, withTools } from "../seen";
import { ALLOW_ALL, type Env, type ProjectSetup, type Rule } from "../server";

/** A project whose shell rules say `effect` of a `touch`, and `rest` of any other line. */
const touches = (effect: Rule["effect"], rest: Rule["effect"] = "allow"): Rule[] => [
  ...ALLOW_ALL,
  { action: "shell", resource: "*", effect: rest },
  { action: "shell", resource: "touch *", effect },
];

/** As `checks` gives, but with nothing that names a check. */
const UNNAMED: ProjectSetup = { features: { flags: { critic: false } } };

export const OWN_RUN: readonly Check[] = [
  {
    name: "exec: OMH's run gets the environment the host's shell gave the session's last call, which the TUI sets for each session it opens (#108)",
    run: async (env) => {
      env.model.script(
        { when: "check:exec-env", ...shell("env") },
        { when: "check:exec-env", text: "done" }
      );
      const session = await env.session();
      // As the TUI does with its own environment. The server's home, so the shell reads no profile.
      const variables = { PATH: "/usr/bin:/bin", HOME: join(env.root, "home"), OMH_CHECK: "tui" };
      await env.client.session.environment({ sessionID: session, variables });
      const since = Date.now();
      // The probe runs the same `env` through `exec` at the stop.
      await env.client.session.prompt({ sessionID: session, text: "check:exec-env" });
      const ran = await env.waitFor((r) => r.event === "exec" && r.session === session, since);
      const after = only(env, "toolAfter", session, since, (r) => callOf(r).kind === "shell");
      sameEnvironment(outputOf(after.result), outputOf(ran.result));
    },
  },
  {
    name: "exec: before a session's first shell call, OMH's run gets what the host's shell gives a session with no environment of its own (#108)",
    run: async (env) => {
      const host = await prompt(env, "check:shell-env", [shell("env"), { text: "done" }]);
      await stopOf(env, host.session, host.since);
      const { session, since } = await prompt(env, "check:exec-env", [{ text: "done" }]);
      const ran = await env.waitFor((r) => r.event === "exec" && r.session === session, since);
      const after = only(
        env,
        "toolAfter",
        host.session,
        host.since,
        (r) => callOf(r).kind === "shell"
      );
      sameEnvironment(outputOf(after.result), outputOf(ran.result));
    },
  },
  {
    name: "exec: in a project that denies the check, OMH's run at a stop starts nothing, and the notice says why (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-denied", touches("deny"), checks(TOUCH));
      const { session } = await promptConductor(env, "check:denied", directory, adds("denied"));
      await untilRead(env, "check:denied", `not allowed to run ${TOUCH}`);
      expect(!existsSync(join(directory, TOUCHED)), "the denied check ran");
      await inactive(env, session);
    },
  },
  {
    name: "exec: OMH's run of a line asks for what the Conductor's own call of it asks, and an allowed one waits for nobody (#132)",
    run: async (env) => {
      const lines = [`${TOUCH} && touch .git/b`, `cd . && ${TOUCH}`, `CI=1 ${TOUCH}`];
      for (const [i, line] of lines.entries()) {
        const directory = env.projectUnder(`check-allowed-${i}`, ALLOW_ALL, checks(line));
        const marker = `check:allowed-${i}`;
        // The Conductor's run is for the tree before the change, so the stop needs OMH's.
        const { session, since } = await promptConductor(
          env,
          marker,
          directory,
          shell(line),
          adds("changed")
        );
        await untilRead(env, marker, `${line} passed on`);
        await inactive(env, session);
        const asked = rows(env, "evaluate", session, since)
          .map((r) => r.asked as { action: string })
          .filter(({ action }) => action === "shell")
          .map((ask) => JSON.stringify(ask));
        const seen = `for \`${line}\` the host was asked ${asked.join(" and ")}`;
        expect(asked.length === 2 && asked[0] === asked[1], seen);
      }
    },
  },
  {
    name: "exec: in a project that asks, OMH's run waits for the user's answer in its own session, and an `always` holds for the next (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-asked", touches("ask"), checks(TOUCH));
      const file = join(directory, TOUCHED);
      const answer = async (marker: string, decision: "once" | "always" | "reject") => {
        rmSync(file, { force: true });
        const { session } = await promptConductor(env, marker, directory, adds(decision));
        const { id, action, resources } = await openRequest(env, session);
        const asked = `${action} ${resources.join(", ")}`;
        expect(asked === `shell ${TOUCH}`, `OMH's run asked for ${asked}`);
        expect(!existsSync(file), "the check ran before the user answered");
        await env.client.permission.reply({ sessionID: session, requestID: id, decision });
        const said = decision === "reject" ? `not allowed to run ${TOUCH}` : `${TOUCH} passed on`;
        await untilRead(env, marker, said);
        const ran = existsSync(file);
        expect(ran === (decision !== "reject"), `after ${decision}, ran is ${ran}`);
        await inactive(env, session);
      };
      await answer("check:asked-reject", "reject");
      await answer("check:asked-once", "once");
      await answer("check:asked-always", "always");
      await promptConductor(env, "check:asked-again", directory, adds("again"));
      await untilRead(env, "check:asked-again", `${TOUCH} passed on`);
    },
  },
  {
    // The host's own parser is the reference: a name it gives and OMH doesn't is a command that no
    // rule of the user's sees.
    name: "exec: OMH names each command of a line as the host does, or asks for the whole line too (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-names", ALLOW_ALL, checks("true"));
      for (const [i, line] of NAMED.entries()) {
        const marker = `check:names-${i}.`;
        const { session, since } = await promptConductor(env, marker, directory, shell(line));
        await inactive(env, session);
        const [asked] = rows(env, "evaluate", session, since)
          .map((r) => r.asked as { action: string; resources: string[] })
          .filter(({ action }) => action === "shell");
        const names = resourcesOf(line);
        const whole = names.includes(`/bin/sh -c ${line}`);
        const missed = (asked?.resources ?? []).filter((name) => !names.includes(name));
        const seen = `for \`${line}\` the host names ${asked?.resources.join(", ")}, OMH ${names.join(", ")}`;
        expect(asked !== undefined && (whole || missed.length === 0), seen);
      }
    },
  },
  {
    name: "exec: after the user's no at a push, OMH asks them about the push, and never for the check again (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-no-push", touches("ask"), checks(TOUCH));
      const marker = "check:no-push";
      const commits = shell("git add -A && git commit -qm probe");
      const replies = [adds("push"), commits, shell("git push")];
      const { session } = await promptConductor(env, marker, directory, ...replies);
      const { id } = await openRequest(env, session);
      await env.client.permission.reply({ sessionID: session, requestID: id, decision: "reject" });
      const { asked } = await openQuestion(env, session);
      expect(asked.endsWith("Push unverified?"), `OMH asked: ${asked}`);
      const open = await env.client.permission.list({ sessionID: session });
      expect(open.length === 0, "a permission request was open beside the question");
      await env.client.session.interrupt({ sessionID: session });
      await inactive(env, session);
      expect(!existsSync(join(directory, TOUCHED)), "the refused check ran");
    },
  },
  {
    name: "exec: the user's interrupt closes OMH's request, at a stop and at a push, and the session takes the next prompt (#132)",
    run: async (env) => {
      const directory = env.projectUnder("check-interrupted", touches("ask"), checks(TOUCH));
      const commits = shell("git add -A && git commit -qm probe");
      for (const [marker, replies] of [
        ["check:interrupted-stop", [adds("stop")]],
        ["check:interrupted-push", [adds("push"), commits, shell("git push")]],
      ] as const) {
        const { session } = await promptConductor(env, marker, directory, ...replies);
        await openRequest(env, session);
        await env.client.session.interrupt({ sessionID: session });
        await until(
          async () => (await env.client.permission.list({ sessionID: session })).length === 0,
          `${marker}: the request stayed open after the interrupt`
        );
        await inactive(env, session);
        const next = `${marker}-next`;
        await env.client.session.prompt({ sessionID: session, text: next });
        await until(async () => withTools(env, next).length > 0, `${marker}: no next prompt ran`);
        await env.client.session.interrupt({ sessionID: session });
        await inactive(env, session);
      }
      expect(!existsSync(join(directory, TOUCHED)), "an interrupted check ran");
    },
  },
  {
    name: "exec: a check that can hide a command asks the user, though each command it shows is allowed (#132)",
    run: async (env) => {
      const hides = checks(`${TOUCH}$(true)`);
      const directory = env.projectUnder("check-hides", touches("allow", "ask"), hides);
      const { session } = await promptConductor(env, "check:hides", directory, adds("hides"));
      await openRequest(env, session);
      expect(!existsSync(join(directory, TOUCHED)), "the check ran before the user answered");
      await env.client.session.interrupt({ sessionID: session });
      await inactive(env, session);
    },
  },
  {
    name: "onIdle, postNotice: in a project with no check, `opencode run` that adds a file exits 0, and OMH's notice adds no request (#127)",
    run: async (env) => {
      const directory = env.projectUnder("unnamed-run", ALLOW_ALL, UNNAMED);
      const marker = "check:unnamed-run";
      env.model.script({ when: marker, ...adds("by-run") }, { when: marker, text: "done" });
      const since = Date.now();
      const run = await env.runCli(marker, 10_000, { directory });
      expect(run.exitCode === 0, `it exited ${run.exitCode} and printed ${run.stderr}`);
      expect(existsSync(join(directory, "by-run.txt")), "the agent added no file");
      const session = String((await env.waitFor((r) => r.event === "evaluate", since)).session);
      await untilInInbox(env, session, "no check yet");
      await inactive(env, session);
      const requests = withTools(env, marker).length;
      expect(requests === 2, `the run took ${requests} requests`);
    },
  },
  {
    name: "ask, exec: at a push in a project with no check, the command the user types is kept, and runs once they allow it (#127)",
    run: async (env) => {
      const directory = env.projectUnder("unnamed-push", touches("ask"), UNNAMED);
      const marker = "check:unnamed-push";
      const commits = shell("git add -A && git commit -qm probe");
      const replies = [adds("push"), commits, shell("git push"), { text: "done" }];
      const { session } = await promptConductor(env, marker, directory, ...replies);
      const { id, asked } = await openQuestion(env, session);
      expect(asked.startsWith("Which command checks this project?"), `OMH asked: ${asked}`);
      const answer = { answer: TOUCH };
      await env.client.session.form.reply({ sessionID: session, formID: id, answer });
      const request = { sessionID: session, requestID: (await openRequest(env, session)).id };
      expect(!existsSync(join(directory, TOUCHED)), "the command ran before the user allowed it");
      await env.client.permission.reply({ ...request, decision: "once" });
      await untilRead(env, marker, `checks this project: \`${TOUCH}\``);
      await inactive(env, session);
      expect(existsSync(join(directory, TOUCHED)), "the command never ran");
      const kept = readFileSync(join(directory, ".git/omh/check.json"), "utf8");
      expect(kept.includes(`"command":"${TOUCH}"`), `OMH kept ${kept}`);
      // The project has no remote, so git's own words show that the push went on.
      const read = toolOutputs(env.model.requests(marker)).join(" | ");
      expect(read.includes("push destination"), `the agent read ${read}`);
    },
  },
];

/** Lines that a check may be, or may try to pass as. The Conductor runs each, so none does anything. */
const NAMED = [
  "true a && CI=1 true b | true c",
  "cd . && ! true a",
  `true -m "not (a or b)" '*' && time true b # it's`,
  "true a \\ # && true b",
  "true \\$'\\' && true b && true 'c'",
  "true a $(true b)",
  "(cd . && true a)",
  "true a > /dev/null",
];

/**
 * What a shell sets on its own (zsh sets `LOGNAME` when the environment has none), and the session's
 * id, which `exec` doesn't get.
 */
const SHELL_OWN = new Set(["_", "LOGNAME", "OLDPWD", "OPENCODE_SESSION_ID", "PWD", "SHLVL"]);

/**
 * Fails unless what `env` printed in the host's shell and in OMH's run is the same, but for what a
 * shell sets on its own. `PATH` may differ only by one folder at its end: ripgrep's, which the host's
 * shell tool appends.
 */
function sameEnvironment(inHost: string, inOmh: string): void {
  const host = variables(inHost);
  const omh = variables(inOmh);
  const differ = [...new Set([...host.keys(), ...omh.keys()])]
    .filter((name) => !SHELL_OWN.has(name) && host.get(name) !== omh.get(name))
    .filter((name) => name !== "PATH" || !oneFolderMore(host.get(name), omh.get(name)))
    .map(
      (name) =>
        `${name} (${shown(host.get(name))} in the host's shell, ${shown(omh.get(name))} in OMH's run)`
    );
  expect(differ.length === 0, `these differ: ${differ.join(", ")}`);
}

function oneFolderMore(longer: string | undefined, shorter: string | undefined): boolean {
  if (longer === undefined || shorter === undefined || !longer.startsWith(`${shorter}:`))
    return false;
  return !longer.slice(shorter.length + 1).includes(":");
}

/** The variables `env` printed, by name. A line inside a value that spans lines is skipped. */
function variables(output: string): Map<string, string> {
  const set = output.split("\n").filter((line) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(line));
  return new Map(
    set.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])
  );
}

const shown = (value: string | undefined) =>
  value === undefined ? "unset" : JSON.stringify(value);

/** What OMH's own features ask in the session, and the id of the form, once there is one. */
async function openQuestion(env: Env, session: string): Promise<{ id: string; asked: string }> {
  const open = () => env.client.session.form.list({ sessionID: session });
  await until(async () => (await open()).length > 0, "OMH asked nothing");
  const [form] = await open();
  if (!form) throw new Error("the question closed by itself");
  return { id: form.id, asked: form.fields[0].description ?? "" };
}

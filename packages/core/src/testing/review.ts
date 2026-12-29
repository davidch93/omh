// What the suites of the review before a push share: a quest with the Critic on, whose change it reads.
import { expect } from "bun:test";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  callsTo,
  conductorIdle,
  type FakeScripts,
  type Started,
  type StartOptions,
  shell,
  userPrompt,
} from "../testing";
import { allowed, CHECK, found, push, questing } from "./ship";

export const PASSES = { exitCode: 0 };
export const blocking = {
  path: "c0.ts",
  line: 4,
  severity: "blocking",
  why: "Loses a row.",
} as const;
export const missed = {
  path: "c2.ts",
  line: 7,
  severity: "blocking",
  why: "Loses it too.",
} as const;
export const minor = {
  path: "c1.ts",
  line: 9,
  severity: "minor",
  why: "Names the old flag.",
} as const;

/** Commits a change of one line in one file, and nothing else in the work tree. */
export async function change(omh: Started): Promise<void> {
  await writeFile(join(omh.repo.path, "c0.ts"), `// ${randomUUID()}\n`);
  await omh.repo.git("add", "c0.ts");
  await omh.repo.git("commit", "-qm", "change");
}

/** The remote's `branch` holds what `HEAD` does, as after a push. */
export const publish = (omh: Started, branch: string) =>
  omh.repo.git("update-ref", `refs/remotes/origin/${branch}`, "HEAD");

/**
 * A quest with the Critic on, whose check passes and whose user says yes to a push. It starts on
 * a commit the remote has.
 */
export async function critical(
  script: FakeScripts = found(),
  uncommitted: Record<string, string> = {},
  options: object = {},
  start: StartOptions = {}
): Promise<Started> {
  const omh = await questing(
    {
      ...start,
      options: { check: CHECK, flags: { critic: true }, ...options },
      script: { exec: () => PASSES, ask: () => ({ kind: "option", id: "push" }), ...script },
    },
    uncommitted
  );
  await publish(omh, "main");
  return omh;
}

/** The same, with a change committed. */
export async function changed(...quest: Parameters<typeof critical>): Promise<Started> {
  const omh = await critical(...quest);
  await change(omh);
  return omh;
}

/** The same, with that change refused over `blocking`, and another one committed since. */
export async function fixed(script: FakeScripts = found(), options: object = {}): Promise<Started> {
  const omh = await changed(found(blocking), {}, options);
  expect(await push(omh)).toMatchObject({ kind: "refused" });
  Object.assign(omh.driver.script, script);
  await change(omh);
  return omh;
}

export const helpers = (omh: Started) => callsTo(omh, "createHelper").map((call) => call.args[0]);
export const reviews = async (omh: Started) => (await omh.ctx.runner.read("s1"))?.reviews;
export const questions = (omh: Started) => callsTo(omh, "ask").map((call) => call.args[1].text);

/** The Conductor stops, and the user sends `prompt`. */
export const next = async (omh: Started, prompt: string) => {
  await omh.driver.emitIdle(conductorIdle());
  await omh.driver.emitUserPrompt(userPrompt(prompt));
};
/** Work on what the user sent, which an edit starts, up to its push, and what came of that. */
export const work = async (omh: Started) => {
  const edit = shell(omh, "", { tool: "edit", kind: "edit", paths: ["c0.ts"] });
  await omh.driver.emitToolAfter(edit, { exitCode: null, output: "", ms: null });
  await change(omh);
  return push(omh);
};
/** A push that goes out, which the remote then has. */
export const letOut = async (omh: Started) => {
  expect(await push(omh)).toEqual(allowed);
  await publish(omh, "feat");
};

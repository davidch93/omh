// OMH started on the fake host, in a git repo of its own.
import { CAST, nameOf, type Role } from "@omh/assets";
import { createFakeHost, type FakeDriver, type FakeExec, type FakeScripts } from "../host/fake";
import { AGENT, type ExecOptions } from "../host/types";
import { MODULES, type StartInput, type Stop, start, wire } from "../plugin";
import { run } from "../proc";
import type { FeatureContext, ModuleContext, OmhModule, RunnerParts } from "../runtime/module";
import type { TraceRow } from "../trace/rows";
import { type GitRepo, gitRepo } from "./repo";
import { joinFacts, stopFacts } from "./state";

/**
 * Runner pieces that finish at once: facts from `stopFacts()`, green joins, notices named for their
 * template, and questions offering both choices.
 */
export function stubParts(): RunnerParts {
  const notice = (template: string) => () => ({ label: `OMH ${template}`, text: template });
  const question = (kind: string) => () => ({
    title: kind,
    text: `${kind}?`,
    options: [
      { id: "continue" as const, label: "Continue" },
      { id: "stop" as const, label: "Stop" },
    ],
  });
  return {
    facts: async () => ({ kind: "ok", stop: stopFacts() }),
    effects: { verify: async () => joinFacts() },
    notices: { verifying: notice("verifying"), green: notice("green"), red: notice("red") },
    questions: { escalation: question("escalation") },
  };
}

export interface Started extends AsyncDisposable {
  repo: GitRepo;
  driver: FakeDriver;
  /** The context every module got. */
  ctx: ModuleContext;
  stop: Stop;
  /** The trace's rows, in file order. */
  rows(): Promise<TraceRow[]>;
}

export interface StartOptions extends Omit<StartInput, "directory"> {
  /** Where it starts, such as a `linkedWorktree`, and gone with it. A new repo when left out. */
  repo?: GitRepo;
  script?: FakeScripts;
  modules?: readonly OmhModule[];
  /** `stubParts()` when left out. */
  parts?: (ctx: FeatureContext) => RunnerParts;
}

const ROLES = Object.keys(CAST) as Role[];

/**
 * What OMH said so far that names an agent wrongly for its reader (#129): a model's text or a row of
 * the `trace` with a character's name in it, and a label or a question with a role that has no
 * character beside it.
 */
function misnamed({ shown, read, agent }: FakeDriver, trace: readonly string[]): string[] {
  const prompts = Object.values(AGENT).map(
    (id) => agent(id, { id, mode: "subagent" })?.prompt ?? ""
  );
  const names = ROLES.flatMap((role) => CAST[role].character.split(" "));
  const isBare = (text: string) => (role: Role) =>
    text.replaceAll(nameOf(role, "user"), "").includes(CAST[role].role);
  return [
    ...[...prompts, ...read, ...trace].filter((text) => names.some((name) => text.includes(name))),
    ...shown.filter((text) => ROLES.some(isBare(text))),
  ];
}

/**
 * OMH started on the fake host in a git repo, both gone when its `await using` binding ends. That end
 * throws if OMH named an agent wrongly for a reader, so every session a test runs checks it.
 */
export async function startOnFake(options: StartOptions = {}): Promise<Started> {
  const { script, modules = [], parts = stubParts, repo = await gitRepo(), ...input } = options;
  const { host, driver } = createFakeHost(script);
  let ctx: ModuleContext | undefined;
  const probe: OmhModule = {
    name: "probe",
    register: (context) => {
      ctx = context;
    },
  };
  try {
    const stop = await start(host, { ...input, directory: repo.path }, [...modules, probe], parts);
    if (ctx === undefined) throw new Error("startOnFake: OMH registered no module");
    const { trace } = ctx;
    return {
      repo,
      driver,
      ctx,
      stop,
      rows: async () => {
        const read = await trace.read();
        if (read.kind === "failed") throw new Error(read.reason);
        return read.rows;
      },
      [Symbol.asyncDispose]: async () => {
        // Before the stop, which releases the agents.
        const traced = await trace.read();
        const rows = traced.kind === "ok" ? traced.rows.map((row) => JSON.stringify(row)) : [];
        const wrong = misnamed(driver, rows);
        await stop().catch(() => undefined);
        await repo[Symbol.asyncDispose]();
        if (wrong.length > 0) {
          const rule = '"Names of agents" in AGENTS.md';
          throw new Error(`an agent named wrongly for its reader (${rule}):\n${wrong.join("\n")}`);
        }
      },
    };
  } catch (failure) {
    await repo[Symbol.asyncDispose]();
    throw failure;
  }
}

/** As `startOnFake`, with OMH's own features and pieces: for a quest that crosses them. */
export const startOmh = (options: StartOptions = {}): Promise<Started> =>
  startOnFake({ modules: MODULES, parts: wire, ...options });

/**
 * OMH's own run of the check, as the adapter makes it: the real `/bin/sh`, with no `pipefail` and
 * both streams in one. As a fake host's `exec`, it gives the exit code that shell gives.
 */
export async function shExec(
  command: string,
  { cwd, timeoutMs }: Pick<ExecOptions, "cwd" | "timeoutMs">
): Promise<FakeExec> {
  const done = await run(["/bin/sh", "-c", `exec 2>&1\n${command}`], { cwd, timeoutMs });
  return { exitCode: done.exitCode, output: done.stdout };
}

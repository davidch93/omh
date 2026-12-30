// `bun play.ts <checkout>`: plays orders of events through that checkout's OMH, on the fake host. The
// orders come as JSON on stdin, and one line of JSON goes out for each. `probe.ts` starts it.
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Started, startOnFake } from "../../../../packages/core/src/testing";

export interface Job {
  orders: string[][];
  options: Record<string, unknown>;
}

/** What one event made OMH do. */
export interface Played {
  event: string;
  /** A line for each thing that OMH recorded, ran, said or asked. */
  lines: string[];
  /** What an agent or the user read: a notice's text, a question, a refusal, the Critic's brief. */
  texts: string[];
  /** What became of a push, such as `refused/review`. `UNREAD`: it went out with no review of its tree. */
  push?: string;
}

export interface Order {
  events: string[];
  played: Played[];
  /** The quest's node after the last event, and its outcome. */
  end: string;
}

type Row = Awaited<ReturnType<Started["rows"]>>[number];
type Call = Started["driver"]["calls"][number];
type Scripts = NonNullable<NonNullable<Parameters<typeof startOnFake>[0]>["script"]>;
type Failure =
  | { kind: "refused"; reason: string }
  | { kind: "failed"; exitCode: number; output: string }
  | { kind: "threw"; error: unknown };

/** What `name=value` events set, for all that comes after them. */
interface Settings {
  check: string;
  critic: string;
  answer: string;
  remote: string;
}

const CHECK = "./check.sh";
const ALIASES: Readonly<Record<string, string>> = {
  check: `sh:${CHECK}`,
  commit: "sh:git add -A && git commit -qm work",
  push: "sh:git push -q origin HEAD",
};
const ANSWERS: Readonly<Record<string, readonly string[]>> = {
  yes: ["push", "continue"],
  no: ["cancel", "stop"],
};

const checkout = process.argv[2];
if (checkout === undefined) throw new Error("usage: bun play.ts <checkout>");
// As that checkout's tests run: with no variable of git's, and none of the developer's git settings.
await import(join(checkout, "test/preload.ts"));
const core: typeof import("../../../../packages/core/src/testing") = await import(
  join(checkout, "packages/core/src/testing.ts")
);
const { MODULES, wire }: typeof import("../../../../packages/core/src/plugin") = await import(
  join(checkout, "packages/core/src/plugin.ts")
);

const { orders, options } = (await Bun.stdin.json()) as Job;
for (const events of orders) console.log(JSON.stringify(await play(events)));

async function play(events: string[]): Promise<Order> {
  const settings: Settings = { check: "pass", critic: "pass", answer: "yes", remote: "ok" };
  await using omh = await core.startOnFake({
    modules: MODULES,
    parts: wire,
    options: { check: CHECK, ...options },
    script: scripts(settings),
  });
  const { path } = omh.repo;
  await setUp(path, settings);

  const played: Played[] = [];
  const read = new Set<string>();
  const plain = plainer(path);
  for (const [at, event] of events.entries()) {
    const [calls, rows] = [omh.driver.calls.length, (await omh.rows()).length];
    const failure = await emit(omh, ALIASES[event] ?? event, at + 1, settings).catch(
      (error): Failure => ({ kind: "threw", error })
    );
    const newRows = (await omh.rows()).slice(rows);
    const newCalls = omh.driver.calls.slice(calls);
    for (const row of newRows) {
      if (row.kind === "review" && row.verdict !== "error") read.add(row.tree);
    }
    const lines = [...newRows.flatMap(rowLine), ...newCalls.flatMap(callLine), ...failed(failure)];
    const texts = newCalls.flatMap(textOf);
    if (failure?.kind === "refused") texts.push(failure.reason);
    const push = newRows.flatMap((row) => pushed(row, read)).join("+");
    const seen = { lines: lines.map(plain), texts: texts.map(plain) };
    played.push({ event, ...seen, ...(push ? { push } : {}) });
  }
  const quest = await omh.ctx.runner.read("s1");
  const end = quest ? [quest.node, quest.outcome ?? []].flat().join("/") : "no quest";
  return { events, played, end };
}

function scripts(settings: Settings): Scripts {
  return {
    topAgent: () => "conductor",
    exec: (command, { cwd }) => sh(command, cwd),
    createHelper: ({ prompt }) => review(settings.critic, prompt),
    ask: (_, { options: given }) => {
      const wanted = ANSWERS[settings.answer] ?? [settings.answer];
      const option = given.find(({ id }) => wanted.includes(id));
      return option ? { kind: "option", id: option.id } : { kind: "dismissed" };
    },
  };
}

/**
 * What the Critic submits. `block` and `minor` give a defect that the user let through its number, as
 * the brief asks. `worse` gives none, as for a change that made the defect worse.
 */
function review(finds: string, prompt: string) {
  if (finds === "fail") return {};
  if (finds === "pass") return { submits: [{ defects: [] }] };
  const severity = finds === "minor" ? "minor" : "blocking";
  const isSettled = finds !== "worse" && prompt.includes("## Settled by the user");
  const settled = isSettled ? { settled: 1 } : {};
  const defect = { path: "a.ts", line: 1, severity, why: "Loses a row.", ...settled };
  return { submits: [{ defects: [defect] }] };
}

/** One commit, which a bare repo inside `.git` has too. The check and the remote read `.git/probe`. */
async function setUp(repo: string, settings: Settings): Promise<void> {
  const [state, remote] = [join(repo, ".git/probe"), join(repo, ".git/remote.git")];
  await mkdir(state);
  await apply(repo, settings);
  await writeFile(join(repo, "a.ts"), "// 0\n");
  // It names no path of this run, so a tree is the same on every run and in every checkout.
  const script =
    'at=$(git rev-parse --git-common-dir)/probe; cat "$at/says"; exit $(cat "$at/check")';
  await writeFile(join(repo, "check.sh"), `#!/bin/sh\n${script}\n`);
  await chmod(join(repo, "check.sh"), 0o755);
  await must(
    `git config user.name Probe && git config user.email probe@example.invalid
    git add -A && git commit -qm base && git init -q --bare '${remote}'
    git remote add origin '${remote}' && git push -q -u origin HEAD`,
    repo
  );
  const hook = join(remote, "hooks/pre-receive");
  await mkdir(dirname(hook), { recursive: true });
  await writeFile(hook, `#!/bin/sh\nexit $(cat '${state}/remote')\n`);
  await chmod(hook, 0o755);
}

async function apply(repo: string, { check, remote }: Settings): Promise<void> {
  const [verdict, ...says] = check.split(":");
  const passes = verdict === "pass";
  const files = {
    check: passes ? "0" : "1",
    says: says.join(":") || (passes ? "ok" : "1 fail"),
    remote: remote === "ok" ? "0" : "1",
  };
  for (const [name, text] of Object.entries(files)) {
    await writeFile(join(repo, ".git/probe", name), `${text}\n`);
  }
}

/** One event, as the host would report it. */
async function emit(
  omh: Started,
  event: string,
  at: number,
  settings: Settings
): Promise<Failure | undefined> {
  const [, kind = "", rest = ""] = /^(\w+)[:=]?(.*)$/s.exec(event) ?? [];
  const { repo, driver } = omh;
  switch (kind) {
    case "prompt":
      await driver.emitUserPrompt(core.userPrompt(rest || "Do it, and push"));
      return undefined;
    case "stop": {
      const background = { reports: rest === "waiting" ? 1 : 0, shells: [] };
      await driver.emitIdle(core.conductorIdle({ cwd: repo.path, background }));
      return undefined;
    }
    case "user":
      await must(rest, repo.path);
      return undefined;
    case "edit":
      return edit(omh, join(repo.path, rest || "a.ts"), `// ${at}\n`);
    case "sh":
      return shell(omh, rest);
    default:
      if (event.startsWith("check:") || !(kind in settings)) throw new Error("no such event");
      settings[kind as keyof Settings] = rest;
      await apply(repo.path, settings);
      return undefined;
  }
}

async function edit(omh: Started, path: string, text: string): Promise<Failure | undefined> {
  const as = { tool: "edit", kind: "edit", paths: [path] } as Partial<
    ReturnType<typeof core.shell>
  >;
  const call = core.shell(omh, "", as);
  const before = await omh.driver.emitToolBefore(call);
  if (before.kind === "refused") return before;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  await omh.driver.emitToolAfter(call, { exitCode: null, output: "", ms: null });
  return undefined;
}

async function shell(omh: Started, command: string): Promise<Failure | undefined> {
  const call = core.shell(omh, command);
  const before = await omh.driver.emitToolBefore(call);
  if (before.kind === "refused") return before;
  const ran = await sh(before.command ?? command, omh.repo.path, before.pipefail);
  await omh.driver.emitToolAfter(call, { ...ran, ms: 1_000 });
  return ran.exitCode === 0 ? undefined : { kind: "failed", ...ran };
}

/** A trace row as one line, without what only counts or times. */
function rowLine(row: Row): string[] {
  switch (row.kind) {
    case "start":
      return [`quest    ${row.quest} starts at ${row.node}`];
    case "done":
      return [`quest    ${row.quest} ends: ${row.outcome}`];
    case "transition":
      return [`move     ${row.from} -> ${row.to} (${row.note})`];
    case "receipt": {
      const not = row.counted ? "" : `, does not count: ${row.reason}`;
      return [`receipt  exit ${row.exit} on ${row.tree}, run by ${row.by}${not}`];
    }
    case "review":
      return [
        `review   ${row.verdict}: ${row.blocking} blocking, ${row.minor} minor, on ${row.tree}`,
      ];
    case "ship":
      return [`push     ${row.verdict}${row.rule ? ` (${row.rule})` : ""}`];
    case "fault":
      return [`FAULT    during ${row.during}: ${row.reason}`];
    default:
      return [];
  }
}

function callLine(call: Call): string[] {
  switch (call.method) {
    case "exec":
      return [`omh ran  ${call.args[0]}`];
    case "createHelper":
      return ["critic   starts"];
    case "postNotice":
      return [`notice   ${call.args[1].label}`];
    case "ask":
      return [
        `asks     ${call.args[1].title} [${call.args[1].options.map(({ id }) => id).join(" | ")}]`,
      ];
    default:
      return [];
  }
}

function textOf(call: Call): string[] {
  if (call.method === "createHelper") return [call.args[0].prompt];
  return call.method === "postNotice" || call.method === "ask" ? [call.args[1].text] : [];
}

function failed(failure: Failure | undefined): string[] {
  if (failure?.kind === "refused") return [`refused  ${failure.reason.split("\n")[0]}`];
  if (failure?.kind === "threw") return [`THREW    ${failure.error}`];
  if (failure === undefined) return [];
  return [`exit ${failure.exitCode}   ${failure.output.trim().split("\n").at(-1)}`];
}

function pushed(row: Row, read: ReadonlySet<string>): string[] {
  if (row.kind !== "ship") return [];
  const out = row.verdict === "ok" || row.verdict === "confirmed";
  const unread = out && !(row.tree !== undefined && read.has(row.tree));
  return [`${row.verdict}${row.rule ? `/${row.rule}` : ""}${unread ? " UNREAD" : ""}`];
}

/** Makes texts the same on every run: a number for each tree or commit, and no path or time. */
function plainer(repo: string): (text: string) => string {
  const names = new Map<string, string>();
  const name = (id: string) => {
    const key = id.slice(0, 7);
    // A word can look like a short id. One with no digit counts only once its full id has come.
    if (!names.has(key) && !/\d/.test(id)) return id;
    if (!names.has(key)) names.set(key, `#${names.size + 1}`);
    return names.get(key) as string;
  };
  return (text) =>
    text
      .replaceAll(repo, "<repo>")
      .replace(/\b[0-9a-f]{7}(?:[0-9a-f]{33})?\b/g, name)
      .replace(/\b\d+(\.\d+)? ?(ms|s|min)\b/g, "<time>");
}

async function sh(command: string, cwd: string, pipefail = false) {
  const flags = pipefail ? ["-o", "pipefail"] : [];
  const run = Bun.spawn(["/bin/bash", ...flags, "-c", `exec 2>&1\n${command}`], { cwd });
  const output = await new Response(run.stdout).text();
  return { exitCode: await run.exited, output };
}

async function must(command: string, cwd: string): Promise<void> {
  const { exitCode, output } = await sh(`set -e\n${command}`, cwd);
  if (exitCode !== 0) throw new Error(`exit ${exitCode} of ${command}: ${output}`);
}

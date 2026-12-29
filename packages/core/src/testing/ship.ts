// What the suites of the ship guard share: a quest with a commit to push, and what OMH made of the push.
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { receipts } from "../gate/receipts";
import type { Defect } from "../graph/quest";
import type { Answer } from "../host/types";
import { shipGuard } from "../ship/guard";
import {
  type FakeScripts,
  ran,
  rowsOf,
  type Started,
  type StartOptions,
  shell,
  startOnFake,
  userPrompt,
} from "../testing";

export const CHECK = "bun run check";

/**
 * OMH with the receipts and the ship guard, one commit, and a quest started in `s1`, on a work tree
 * that also holds `uncommitted`. The Critic is off unless `options` turn it on, so a push waits for
 * the check alone.
 */
export async function questing(
  { options = { check: CHECK }, ...rest }: StartOptions = {},
  uncommitted: Record<string, string> = {}
): Promise<Started> {
  const modules = [shipGuard, receipts];
  const omh = await startOnFake({
    modules,
    ...rest,
    options: { flags: { critic: false }, ...(options as object) },
  });
  await commit(omh, "a.ts");
  for (const [file, text] of Object.entries(uncommitted)) {
    await writeFile(join(omh.repo.path, file), text);
  }
  await omh.driver.emitUserPrompt(userPrompt("Push the branch"));
  return omh;
}

/** Writes `file` and commits the whole work tree. */
export async function commit({ repo }: Pick<Started, "repo">, file: string): Promise<void> {
  await writeFile(join(repo.path, file), `// ${randomUUID()}\n`);
  await repo.git("add", "-A");
  await repo.git("commit", "-qm", file);
}

/** The Conductor's push of the branch, alone in its step. */
export const push = (omh: Pick<Started, "driver" | "repo">) => ran(omh, shell(omh, "git push"));

/** A Critic that finds `defects` in all it reads. */
export const found = (...defects: Defect[]): FakeScripts => ({
  createHelper: () => ({ submits: [{ defects }] }),
});

export const headOf = async (omh: Started) =>
  (await omh.repo.git("rev-parse", "HEAD^{tree}")).trim();

export const rules = async (omh: Started) => (await rowsOf(omh, "ship")).map((row) => row.rule);
export const verdicts = async (omh: Started) =>
  (await rowsOf(omh, "ship")).map((row) => row.verdict);
export const notices = (omh: Started) =>
  omh.driver.calls.flatMap((call) => (call.method === "postNotice" ? [call.args[1]] : []));
/** What a push made OMH do, its notices aside. */
export const steps = ({ calls }: Started["driver"]) =>
  calls.map((call) => call.method).filter((method) => method !== "postNotice");
export const answers = (answer: Answer): StartOptions => ({ script: { ask: () => answer } });
export const allowed = { kind: "allowed" } as const;

/**
 * Resolves once two calls have posted the notice that comes right before a call waits for the check
 * or the Critic, and no notice of how a wait ended counts. A scripted run that ends sooner can be over
 * before a slow second call joins it.
 */
export function bothWaiting({ ctx: { host } }: Started): Promise<void> {
  const both = Promise.withResolvers<void>();
  const post = host.postNotice.bind(host);
  let waiting = 0;
  host.postNotice = async (session, notice) => {
    await post(session, notice);
    if (notice.label.startsWith("OMH ▸")) waiting += 1;
    if (waiting === 2) both.resolve();
  };
  return both.promise;
}

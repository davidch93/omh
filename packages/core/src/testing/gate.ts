// What the suites of the check's receipts share: a quest on a project whose check is named.
import { receipts } from "../gate/receipts";
import { type Started, type StartOptions, startOnFake, userPrompt } from "../testing";

export const CHECK = "bun run check";
/** What a receipt names when the `check` option gives `CHECK`. */
export const OF_CHECK = { command: CHECK, source: "option" } as const;

/** OMH on the fake host with the receipts module, `check` set and a quest started in `s1`. */
export async function questing(options: StartOptions = {}): Promise<Started> {
  const omh = await startOnFake({ modules: [receipts], options: { check: CHECK }, ...options });
  await omh.driver.emitUserPrompt(userPrompt("Fix the failing test"));
  return omh;
}

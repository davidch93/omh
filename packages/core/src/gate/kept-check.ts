// The user's answer to "Which command checks this project?" (#127), kept in `<dir>/check.json` for the
// whole repo: every worktree reads the same file, and no diff or commit sees it. The only reader and
// writer of that format.
import { readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { replacePrivate } from "../files";

const KeptSchema = z.object({
  v: z.literal(1),
  /** `null`: the user said that the project has no check. */
  command: z.string().min(1).nullable(),
  /** Epoch ms, for a person who reads the file. */
  at: z.number().int().nonnegative(),
});
type Kept = z.infer<typeof KeptSchema>;

export const keptFile = (dir: string): string => join(dir, "check.json");

/**
 * The answer, or `undefined` when there is none. Never throws. A file that doesn't parse is set aside
 * as `check.json.invalid.bak`, so the next answer doesn't overwrite what someone typed there.
 */
export async function readKept(dir: string): Promise<Kept["command"] | undefined> {
  const file = keptFile(dir);
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  try {
    return KeptSchema.parse(JSON.parse(text)).command;
  } catch {
    await rename(file, `${file}.invalid.bak`).catch(() => undefined);
    return undefined;
  }
}

/** Keeps `command` in place of any earlier answer. Throws when the write fails. */
export async function keepCheck(dir: string, command: Kept["command"], at: number): Promise<void> {
  const kept: Kept = { v: 1, command, at };
  await replacePrivate(keptFile(dir), `${JSON.stringify(kept)}\n`);
}

/**
 * For the Conductor, beside a failure of a check that the user named: they may have mistyped it, or
 * typed a message for the agent. It can tell which, and OMH can't. Deleting the file only leads back to
 * the question, so no check is dodged that way.
 */
export const keptNote = (dir: string): string =>
  `This check is what the user answered when OMH asked them for one, kept in \`${keptFile(dir)}\`. If that ` +
  "is not a command that checks this project, delete that file: OMH asks them again at the next push.";

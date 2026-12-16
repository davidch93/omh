// The Critic's brief: the first message of a review session, and the schema of its answer. A stop and
// `critic-brief` build both here, so the bench scores what a stop sends.
import { PROMPTS } from "@omh/assets";
import { z } from "zod";
import { diff, diffStat, type GitFailed, type ReadOptions } from "../git";
import { type QuestState, ReviewSchema } from "../graph/quest";
import { withShell } from "../readonly";
import { isLockfile, renderChecklist } from "./checklist";

/** The most of a diff the message holds, in bytes. A larger one the Critic reads file by file. */
const MAX_DIFF_BYTES = 200 * 1024;

/**
 * No file's section of a diff is shorter, so more files than this never fit, and their paths are not
 * passed to git, whose argument list has a limit.
 */
const MIN_SECTION_BYTES = 50;

/** The stored review's defects, so both share one set of caps. */
export const ReviewSubmitSchema = z.object({ defects: ReviewSchema.shape.defects });

/**
 * The prompt, then the checklist for the change from the quest's start tree to `tree`. The prompt
 * comes first so every review starts with the same text, which the prompt cache can hold.
 */
export async function criticMessage(
  root: string,
  state: QuestState,
  tree: string,
  { signal }: ReadOptions = {}
): Promise<{ kind: "ok"; text: string } | GitFailed> {
  const stat = await diffStat(root, state.startTree, tree, { signal });
  if (stat.kind === "failed") return stat;
  if (stat.kind === "too-large") return { kind: "failed", reason: "the diffstat is too large" };

  const paths = stat.stat.files
    .filter((file) => !isLockfile(file))
    .flatMap((file) => (file.from === undefined ? [file.path] : [file.from, file.path]));
  let text: string | undefined;
  if (paths.length <= MAX_DIFF_BYTES / MIN_SECTION_BYTES) {
    const read = await diff(root, state.startTree, tree, { paths, signal });
    if (read.kind === "failed") return read;
    if (read.kind === "ok" && Buffer.byteLength(read.text) <= MAX_DIFF_BYTES) text = read.text;
  }

  const change = { tree, stat: stat.stat, ...(text === undefined ? {} : { diff: text }) };
  const prompt = withShell(PROMPTS.critic).trimEnd();
  return { kind: "ok", text: `${prompt}\n\n${renderChecklist(state, change)}\n` };
}

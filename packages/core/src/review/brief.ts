// The Critic's brief: the first message of a review session, and the schema of its answer. A push
// (#20) and `critic-brief` build both here, so the bench scores what a push sends.
import { PROMPTS } from "@omh/assets";
import { z } from "zod";
import { diff, type GitFailed, pathsOf } from "../git";
import { type QuestState, ReviewSchema } from "../graph/quest";
import { withShell } from "../readonly";
import { type ChangeOptions, changeStat } from "./change";
import { isLockfile, renderChecklist } from "./checklist";

/** The most of a diff the message holds, in bytes. A larger one the Critic reads file by file. */
const MAX_DIFF_BYTES = 200 * 1024;

/** The stored review's defects, so both share one set of caps. */
export const ReviewSubmitSchema = z.object({ defects: ReviewSchema.shape.defects });
export type ReviewSubmit = z.infer<typeof ReviewSubmitSchema>;

/**
 * The prompt, then the checklist for the change from the quest's start tree to `tree`. The prompt
 * comes first so every review starts with the same text, which the prompt cache can hold.
 */
export async function criticMessage(
  root: string,
  state: QuestState,
  tree: string,
  { leaveOut, signal }: ChangeOptions = {}
): Promise<{ kind: "ok"; text: string } | GitFailed> {
  const stat = await changeStat(root, state.startTree, tree, { leaveOut, signal });
  if (stat.kind === "failed") return stat;
  if (stat.kind === "too-large") return { kind: "failed", reason: "the diffstat is too large" };

  const paths = stat.stat.files.filter((file) => !isLockfile(file)).flatMap(pathsOf);
  const read = await diff(root, state.startTree, tree, { paths, signal });
  if (read.kind === "failed") return read;
  const fits = read.kind === "ok" && Buffer.byteLength(read.text) <= MAX_DIFF_BYTES;

  const change = { tree, stat: stat.stat, ...(fits ? { diff: read.text } : {}) };
  const prompt = withShell(PROMPTS.critic).trimEnd();
  return { kind: "ok", text: `${prompt}\n\n${renderChecklist(state, change)}\n` };
}

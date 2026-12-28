// The Critic's brief: the first message of a review session, and the schema of its answer. A push
// (#20) and `critic-brief` build both here, so the bench scores what a push sends.
import { PROMPTS } from "@omh/assets";
import { z } from "zod";
import { diff, type GitFailed, pathsOf, type ReadOptions } from "../git";
import { DefectSchema, QUEST_LIMITS, type QuestState } from "../graph/quest";
import { withShell } from "../readonly";
import { clip } from "../text";
import type { Change } from "./change";
import { isLockfile, renderChecklist, SETTLED } from "./checklist";

/** The most of a diff the message holds, in bytes. A larger one the Critic reads file by file. */
const MAX_DIFF_BYTES = 200 * 1024;

/**
 * A stored defect, but a `why` past its cap is cut and not refused: a second refusal ends the review,
 * and the push would go out unread over a few words too many.
 */
const SubmittedDefectSchema = DefectSchema.extend({
  why: z
    .string()
    // Before `max`, which would refuse first. A `transform` has no JSON Schema to show the model.
    .overwrite((why) => clip(why, QUEST_LIMITS.whyChars))
    .min(1)
    .max(QUEST_LIMITS.whyChars),
});

export const ReviewSubmitSchema = z.object({
  defects: z.array(SubmittedDefectSchema).max(QUEST_LIMITS.defects),
});

/** For a brief that lists what the user let through: a defect found again has its number there. */
const NumberedDefectSchema = SubmittedDefectSchema.extend({
  settled: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(`Its number under "${SETTLED}", when it is one of those.`)
    // One that can't be read is none, so the defect counts, and the review isn't lost over it.
    .catch(undefined),
});
const NumberedSubmitSchema = z.object({
  defects: z.array(NumberedDefectSchema).max(QUEST_LIMITS.defects),
});
export type ReviewSubmit = z.infer<typeof NumberedSubmitSchema>;

/** The schema that goes with the message for `state`: with nothing settled, it asks for no number. */
export const submitSchema = ({ settled }: QuestState): z.ZodType<ReviewSubmit> =>
  settled.length > 0 ? NumberedSubmitSchema : ReviewSubmitSchema;

/**
 * The prompt, then the checklist for `change`. The prompt comes first so every review starts with
 * the same text, which the prompt cache can hold.
 */
export async function criticMessage(
  root: string,
  state: QuestState,
  change: Change,
  { signal }: ReadOptions = {}
): Promise<{ kind: "ok"; text: string } | GitFailed> {
  const paths = change.stat.files.filter((file) => !isLockfile(file)).flatMap(pathsOf);
  const read = await diff(root, change.from, change.tree, { paths, signal });
  if (read.kind === "failed") return read;
  const fits = read.kind === "ok" && Buffer.byteLength(read.text) <= MAX_DIFF_BYTES;

  const prompt = withShell(PROMPTS.critic).trimEnd();
  const checklist = renderChecklist(state, change, fits ? read.text : undefined);
  return { kind: "ok", text: `${prompt}\n\n${checklist}\n` };
}

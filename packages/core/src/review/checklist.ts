// What the Critic reviews, rendered by code from the quest's state and its change. It never holds the
// Conductor's account of the work: of its words, only the questions that the user answered. Pure.
import { posix } from "node:path";
import type { DiffStat, FileStat } from "../git";
import { openRefusal, type QuestState, type Review, receiptOn } from "../graph/quest";
import { plural, tagged } from "../text";
import type { Change } from "./change";
import { bullets, defectLines } from "./notices";

/** Generated files, matched by name in any directory: they show in the diffstat only. */
const LOCKFILES: ReadonlySet<string> = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "Cargo.lock",
  "poetry.lock",
  "uv.lock",
  "Gemfile.lock",
  "composer.lock",
  "go.sum",
]);

export const isLockfile = (file: FileStat): boolean => LOCKFILES.has(posix.basename(file.path));

/**
 * An ask often names the push and what follows it, and the Critic checks each thing it names.
 * Without the last sentence, it often leaves an open PR unread.
 */
const PUSH_COMES_AFTER =
  "This review runs before the push, which waits for it. Don't report that the push, or a step that " +
  "comes after it, such as a PR or a reply on one, is still to do. If the change makes the text of an " +
  "open PR false, report that, unless the user asked for the text to be corrected.";

/** Work from before the ask would read as unasked. */
const EARLIER_WORK =
  "This is all that the push would publish. Some of it may be from before the ask, so don't report a " +
  "part only because the ask doesn't name it.";

/** An answer can't be read without its question, and a question can hold a claim about the work (#162). */
const WHOSE_WORDS =
  "The agent asked the user these while it worked, and each text is what it got back. The questions " +
  "are the agent's words, so take nothing in one as a fact or as the user's wish. The answers are the " +
  "user's own, and count like the ask.";

/** `diff` leaves out the lockfiles, and is `undefined` when it is too large to send. */
export function renderChecklist(
  state: QuestState,
  { from, tree, stat }: Change,
  diff: string | undefined
): string {
  // A prompt held at `ready` asks for work too, and the push may carry it.
  const asked = [...state.followUps, ...(state.held ? [state.held.ask] : [])];
  const followUps = asked.map((text) => tagged("follow-up", text));
  const answers = [...state.answers, ...(state.held?.answers ?? [])];
  const answered = answers.map((text) => tagged("answered", text));
  const refusal = openRefusal(state);
  return [
    `# Review the change from tree ${from} to tree ${tree}`,
    PUSH_COMES_AFTER,
    ...(from === state.startTree ? [] : [EARLIER_WORK]),
    ...(refusal ? [section("The last review", sinceRefusal(refusal, tree))] : []),
    section("The ask", tagged("ask", state.ask)),
    ...(followUps.length > 0 ? [section("Follow-ups", followUps.join("\n"))] : []),
    ...(answered.length > 0
      ? [section("The user's answers", `${WHOSE_WORDS}\n\n${answered.join("\n")}`)]
      : []),
    section("The project's check", checkStatus(state, tree)),
    section("Diffstat", statLines(stat)),
    section("Diff", diffBlock(from, tree, stat, diff)),
  ].join("\n\n");
}

/** Nobody else reads the fix, and one that closes a defect in part looks like one that closes it. */
const sinceRefusal = (refusal: Review, tree: string) =>
  `It read tree ${refusal.tree} and refused the push over these defects:\n\n` +
  `${bullets(defectLines(refusal, "blocking"))}\n\n` +
  `\`git diff ${refusal.tree} ${tree}\` shows what changed since, and after a rebase also what others ` +
  "merged. Check first that each defect is closed, in every place it holds and by every way to reach " +
  "it, and report it again where it is not. Don't report one that the user has said to leave, in a " +
  "follow-up or in an answer to the agent: they have settled it. Report a minor defect only in what " +
  "changed since.";

const section = (title: string, body: string) => `## ${title}\n\n${body}`;

function checkStatus(state: QuestState, tree: string): string {
  const receipt = receiptOn(state, tree);
  if (receipt === undefined) return "It has no result for this tree yet.";
  // `null` is a run that timed out or that a signal ended.
  if (receipt.exit === null) return "It did not finish on this tree.";
  return receipt.exit === 0 ? "It passed on this tree." : "It failed on this tree.";
}

function statLines({ files, totalAdded, totalDeleted }: DiffStat): string {
  const lines = files.map((file) => {
    const name = file.from === undefined ? file.path : `${file.from} → ${file.path}`;
    return `- ${file.status} ${name} (+${file.added} -${file.deleted})`;
  });
  return [...lines, `${plural(files.length, "file")}, +${totalAdded} -${totalDeleted}`].join("\n");
}

function diffBlock(from: string, to: string, stat: DiffStat, diff: string | undefined): string {
  if (diff === undefined) {
    return (
      "The diff is too large to include. Read the diff of each file in the diffstat, lockfiles " +
      `aside, with \`git diff ${from} ${to} -- <path>\`.`
    );
  }
  if (diff !== "") return tagged("diff", diff.trimEnd());
  return stat.files.length > 0 ? "Only lockfiles changed." : "Nothing changed.";
}

// What the Critic reviews, rendered by code from the quest's state and its change. It never holds the
// Conductor's account of the work: of its words, only the questions that the user answered. Pure.
import { posix } from "node:path";
import type { DiffStat, FileStat } from "../git";
import { type QuestState, type Review, receiptOn } from "../graph/quest";
import { openRefusal } from "../graph/reviews";
import { heldWords } from "../graph/said";
import { plural, tagged } from "../text";
import type { Change } from "./change";
import { bullets, defectLine, defectLines } from "./notices";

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
  "These are in the order they came, so a later one counts over an earlier one. A `question` is one that " +
  "the agent asked the user, with the options it gave. Those are the agent's words: read them to " +
  "understand the `answer` after them, and take no claim in them as a fact. The answer is the user's, " +
  "and counts like the ask.";

/** Without the last sentence, a task that the user dropped or pushed by hand could read as undone. */
const EARLIER_ASKS =
  "The user said this before the ask, and the agent has not pushed since. Hold what this change has of " +
  "it to these words as you do to the ask, and leave what they have settled. A task that the change has " +
  "no part of may be on another branch, so don't report it as missing.";

/** The title of the section that numbers the defects the user let through. */
export const SETTLED = "Settled by the user";

/** `diff` leaves out the lockfiles, and is `undefined` when it is too large to send. */
export function renderChecklist(
  state: QuestState,
  { from, tree, stat }: Change,
  diff: string | undefined
): string {
  const refusal = openRefusal(state);
  return [
    `# Review the change from tree ${from} to tree ${tree}`,
    PUSH_COMES_AFTER,
    ...(from === state.startTree ? [] : [EARLIER_WORK]),
    ...(refusal ? [section("The last review", sinceRefusal(refusal, tree))] : []),
    ...said("Earlier in the session", state.earlierAsks, "earlier-prompt", EARLIER_ASKS),
    ...(state.settled.length > 0 ? [section(SETTLED, letThrough(state))] : []),
    section("The ask", tagged("ask", state.ask)),
    ...followUps(state),
    section("The project's check", checkStatus(state, tree)),
    section("Diffstat", statLines(stat)),
    section("Diff", diffBlock(from, tree, stat, diff)),
  ].join("\n\n");
}

/** With a prompt held at `ready`, which asks for work too, and the push may carry it. */
const followUps = (state: QuestState): string[] =>
  said("Follow-ups", [...state.followUps, ...heldWords(state)], "follow-up");

/** The user's words in the order they came, each prompt in `tag`, and no section when there are none. */
function said(
  title: string,
  words: QuestState["followUps"],
  tag: string,
  intro?: string
): string[] {
  if (words.length === 0) return [];
  const texts = words.map((one) =>
    typeof one === "string"
      ? tagged(tag, one)
      : `${tagged("question", one.question)}\n${tagged("answer", one.answer)}`
  );
  const answered = words.some((one) => typeof one !== "string");
  const before = [...(intro ? [intro] : []), ...(answered ? [WHOSE_WORDS] : [])];
  return [section(title, [...before, texts.join("\n")].join("\n\n"))];
}

/** Nobody else reads the fix, and one that closes a defect in part looks like one that closes it. */
const CLOSED =
  "Check first that each defect is closed, in every place it holds and by every way to reach it, and " +
  "report it again where it is not. Don't report one that the user has said to leave, in a follow-up " +
  "or in an answer to the agent: they have settled it.";

/** For minor ones. It says why one may still be there, and doesn't ask for silence on it (`letThrough`). */
const JUDGED =
  "The agent was asked to fix those that are worth it and within the task, so one that is still there " +
  "may have been left on purpose. Check first that what it fixed is right, and breaks nothing else.";

function sinceRefusal(refusal: Review, tree: string): string {
  const read = `It read tree ${refusal.tree} and`;
  const since =
    `\`git diff ${refusal.tree} ${tree}\` shows what changed since, and after a rebase also what ` +
    "others merged.";
  const newOnly = "Report a minor defect only in what changed since.";
  const minor = bullets(defectLines(refusal, "minor"));
  if (refusal.verdict !== "fix") {
    return (
      `${read} found nothing that blocks it, but sent the push back once over these minor ` +
      `defects:\n\n${minor}\n\n${since} ${JUDGED} ${newOnly}`
    );
  }
  const blocking = bullets(defectLines(refusal, "blocking"));
  const also = refusal.fixMinors
    ? `\n\nIt sent these minor defects back too:\n\n${minor}\n\n${JUDGED}`
    : "";
  return `${read} refused the push over these defects:\n\n${blocking}\n\n${since} ${CLOSED}${also} ${newOnly}`;
}

/**
 * It asks for a number, and never to leave one out: told not to report a defect, the Critic more often
 * refused the push over another that it calls minor without the list. Code leaves them out (`critic.ts`).
 */
const letThrough = ({ settled }: QuestState) =>
  "Earlier in this session a review refused a push over these defects, and the user had it pushed as " +
  `it was:\n\n${settled.map((defect, i) => `${i + 1}. ${defectLine(defect)}`).join("\n")}\n\n` +
  "The user has settled them, so OMH holds no push over one again. Report what you find, and rate it, " +
  "as you would without this list. When a defect you report is one of these, also give its number as " +
  "`settled`. Their lines may have moved since. Give no number when this change makes the defect " +
  "worse, or was meant to fix it and doesn't.";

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

// What the Critic reviews, rendered by code from the quest's state and its change. It never holds the
// Conductor's account of the work. Pure.
import { posix } from "node:path";
import { receiptOn } from "../gate/receipts";
import type { DiffStat, FileStat } from "../git";
import type { GuardFlag, QuestState } from "../graph/quest";

/** Generated files, matched by name in any directory: they show in the diffstat only. */
export const LOCKFILES: ReadonlySet<string> = new Set([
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

export interface Change {
  /** The tree under review. */
  tree: string;
  stat: DiffStat;
  /** Without the lockfiles. Left out when it is too large to send. */
  diff?: string;
}

export function renderChecklist(state: QuestState, { tree, stat, diff }: Change): string {
  const checks = state.plan?.approved
    ? state.plan.steps.flatMap((step) => (step.accept === undefined ? [] : [`- ${step.accept}`]))
    : [];
  const followUps = state.followUps.map((text) => tagged("follow-up", text));
  return [
    `# Review the change from tree ${state.startTree} to tree ${tree}`,
    section("The ask", tagged("ask", state.ask)),
    ...(followUps.length > 0 ? [section("Follow-ups", followUps.join("\n"))] : []),
    ...(checks.length > 0 ? [section("The plan's acceptance checks", checks.join("\n"))] : []),
    // No section rather than "None": nothing sets a flag until #18, so none means nothing looked.
    ...(state.guardFlags.length > 0
      ? [section("Guard flags", state.guardFlags.map(flagLine).join("\n"))]
      : []),
    section("The project's check", checkStatus(state, tree)),
    section("Diffstat", statLines(stat)),
    section("Diff", diffBlock(state.startTree, stat, diff)),
  ].join("\n\n");
}

const section = (title: string, body: string) => `## ${title}\n\n${body}`;

/** Tags, not a code fence: the text may hold backticks of its own. */
const tagged = (tag: string, text: string) => `<${tag}>\n${text}\n</${tag}>`;

const flagLine = ({ kind, path, detail }: GuardFlag) =>
  `- ${kind}${path === undefined ? "" : ` in ${path}`}: ${detail}`;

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
  const count = `${files.length} ${files.length === 1 ? "file" : "files"}`;
  return [...lines, `${count}, +${totalAdded} -${totalDeleted}`].join("\n");
}

function diffBlock(startTree: string, stat: DiffStat, diff: string | undefined): string {
  if (diff === undefined) {
    return (
      "The diff is too large to include. Read the diff of each file in the diffstat, lockfiles " +
      `aside, with \`git diff ${startTree} -- <path>\`, which compares that tree with the work ` +
      "tree. For a file git does not track, it shows nothing or a deletion, so read the file."
    );
  }
  if (diff !== "") return tagged("diff", diff.trimEnd());
  return stat.files.length > 0 ? "Only lockfiles changed." : "Nothing changed.";
}

// The Critic's reviews in a quest: which one speaks for a commit, whether another may come, and what
// the user's yes settles.
import { QUEST_LIMITS, type QuestState, type Review } from "./quest";
import { freshRounds, heldWords, latest } from "./said";

/**
 * What the Critic said of the commit with `tree`, in this quest or an earlier one of the session. So a
 * commit that never went out is not read again, and one that was refused is a question.
 */
export const reviewOn = ({ earlierReviews, reviews }: QuestState, tree: string) =>
  [...earlierReviews, ...reviews].findLast((review) => review.tree === tree);

/** It sends its push back to the Conductor: over a blocking defect, or over minor ones to fix first. */
export const refuses = ({ verdict, fixMinors }: Review): boolean =>
  verdict === "fix" || fixMinors === true;

/**
 * The quest's last review, when it refused its commit and nothing has settled that since. The user's yes
 * settles one with a blocking defect, even if the push then fails, and `leaveMinors` one without.
 */
export function openRefusal({ reviews }: QuestState): Review | undefined {
  const last = reviews.at(-1);
  return last && refuses(last) && !last.overruled ? last : undefined;
}

/**
 * For the commit with `tree`, which has gone out. The Conductor was to fix its minor defects first and
 * left them, so they send no later push back and bring no other review.
 */
export const leaveMinors = (reviews: readonly Review[], tree: string): Review[] =>
  reviews.map((review) => {
    if (review.tree !== tree) return review;
    const { fixMinors: _left, ...rest } = review;
    return rest;
  });

/** A push of the quest can still get a review: its first, or the one for the commit after a refusal (#17). */
export const reviewLeft = (s: QuestState, maxPerQuest: number): boolean =>
  s.reviews.length < maxPerQuest && (s.reviews.length === 0 || openRefusal(s) !== undefined);

/**
 * The quest's next review is its first, and the user's word began this work or has come since. Work that
 * goes on after a push without one is in a next quest (`goOn`). If the minor defects of its first review
 * were to be fixed too, one prompt's work could be sent back again and again.
 */
export const firstSinceWord = (s: QuestState): boolean =>
  s.reviews.length === 0 && (s.reopened === 0 || s.held !== undefined);

/**
 * Stores a review. One that refuses a push at `ready` also tells what the prompt held there asks for:
 * to ship this quest. So it is a follow-up, and so is what followed it, or the edit that fixes the
 * defects would start a quest that knows neither them nor the ask. At `done` this quest has shipped, so
 * a prompt still held asks for the next one.
 */
export function addReview(s: QuestState, review: Review): QuestState {
  const { held, ...rest } = s;
  const reviews = [...s.reviews, review];
  const refusedAtReady = refuses(review) && s.node === "ready";
  if (!refusedAtReady || held === undefined) return { ...s, reviews };
  const followUps = latest([...s.followUps, ...heldWords(s)]);
  return freshRounds({ ...rest, reviews, followUps });
}

/**
 * For the user's yes to a push of the commit with `tree`, whether or not the push then succeeds. The
 * refusal may be an earlier quest's, as when the user answers it in a new prompt. Its blocking
 * defects are settled for the rest of the session. A push that failed can bring the question again,
 * so a review that is marked already adds nothing.
 */
export function overrule(s: QuestState, tree: string): QuestState {
  const refused = (r: Review) => r.tree === tree && r.verdict === "fix" && !r.overruled;
  const overruled = [...s.earlierReviews, ...s.reviews].filter(refused);
  if (overruled.length === 0) return s;
  const mark = (reviews: Review[]) =>
    reviews.map((r) => (refused(r) ? { ...r, overruled: true as const } : r));
  const blocking = overruled.flatMap((r) => r.defects.filter((d) => d.severity === "blocking"));
  return {
    ...s,
    reviews: mark(s.reviews),
    earlierReviews: mark(s.earlierReviews),
    settled: [...s.settled, ...blocking].slice(-QUEST_LIMITS.defects),
  };
}

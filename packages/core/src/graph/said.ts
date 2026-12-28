// What the user says after an ask, kept in the order they said it: with the quest, or with the prompt
// it holds at `ready`.
import { type Answered, type FollowUps, type Held, QUEST_LIMITS, type QuestState } from "./quest";

/** The prompt held at `ready`, and what the user said since. */
export const heldWords = ({ held }: QuestState): FollowUps =>
  held ? [held.ask, ...held.followUps] : [];

/** The latest of `said`, each text cut between characters, so the state stays within its caps. */
export function latest(said: FollowUps): FollowUps {
  const cut = (text: string) => [...text].slice(0, QUEST_LIMITS.followUpChars).join("");
  return said
    .slice(-QUEST_LIMITS.followUps)
    .map((one) =>
      typeof one === "string" ? cut(one) : { question: cut(one.question), answer: cut(one.answer) }
    );
}

/** For a prompt that the quest goes on with. */
export function withFollowUp(s: QuestState, text: string): QuestState {
  return freshRounds({ ...s, followUps: latest([...s.followUps, text]) });
}

/**
 * For another prompt while one is `held` at `ready`, which may be what it answers ("yes, do that"). The
 * next quest still starts from the first one's tree, since a script may have begun the work in between.
 * Its time is the last one's, since until then it may only have waited for the user.
 */
export function withHeldFollowUp(s: QuestState, held: Held, text: string, at: number): QuestState {
  return { ...s, held: { ...held, followUps: latest([...held.followUps, text]), at } };
}

/**
 * For the Conductor's questions that the user answered. Unlike a prompt, an answer gives no fresh
 * rounds: the Conductor decides when to ask, so a question must not lift a cap. A quest at `done` keeps
 * them too, since the work they are about may go on in a next one (`goOn`).
 */
export function withAnswers(s: QuestState, answered: Answered[]): QuestState {
  const { held } = s;
  if (answered.length === 0) return s;
  if (held === undefined) return { ...s, followUps: latest([...s.followUps, ...answered]) };
  return { ...s, held: { ...held, followUps: latest([...held.followUps, ...answered]) } };
}

/**
 * What the user's word buys, their prompt as much as `continue` to the escalation question: fresh
 * rounds, still cut short by a repeated failure. The loops are capped because no user is in them,
 * and now one is.
 */
export const freshRounds = (s: QuestState): QuestState => ({
  ...s,
  reopened: 0,
  attempts: { fix: 0 },
});

/**
 * What the user said since the session's last push. Also in a quest that changed nothing, where they may
 * have settled how to do the work, or asked to ship what was there and had it refused.
 */
export function saidSincePush(s: QuestState): FollowUps {
  if (s.outcome === "shipped") return [];
  return latest([...s.earlierAsks, s.ask, ...s.followUps, ...heldWords(s)]);
}

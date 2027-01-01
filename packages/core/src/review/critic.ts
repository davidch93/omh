// The Critic (#20): a helper session that reads what a push would publish, and answers with defects.
// The verdict is code's. `ship/judge.ts` decides when to ask for a review, and what it means for the
// push.
import { CAST } from "@omh/assets";
import type { Defect, QuestState, Review } from "../graph/quest";
import { addReview, reviewOn } from "../graph/reviews";
import { AGENT, type HelperResult } from "../host/types";
import { CRITIC_PERMISSIONS, READ_ONLY } from "../readonly";
import type { FeatureContext, ModuleContext, OmhModule } from "../runtime/module";
import { createShare } from "../share";
import { criticMessage, type ReviewSubmit, submitSchema } from "./brief";
import type { ChangeRead } from "./change";
import { defectLines, reviewNotice } from "./notices";

/** Registered only with the flag on, so an install that never reviews has no agent it can't use. */
export const critic: OmhModule = {
  name: "critic",
  register: async (ctx) => {
    if (!ctx.config.flags.critic) return;
    const { name, color } = CAST.critic;
    // Its review runs on `CRITIC_PERMISSIONS`, whose `read` an agent's rules can't hold.
    const permissions = READ_ONLY;
    await ctx.host.registerAgent({ id: AGENT.critic, mode: "internal", name, color, permissions });
  },
};

export interface ReviewRequest {
  state: QuestState;
  /** The commit's. */
  tree: string;
  /** Its review fails when git could not read it. */
  change: ChangeRead;
  /** The Conductor is to fix its minor defects before the push goes out, so they refuse it too. */
  fixMinors: boolean;
  signal: AbortSignal;
}

export type Reviewed =
  /** `failure` says why no review came back, with the verdict `error`. */
  | { kind: "reviewed"; review: Review; failure: string | undefined }
  /** Nothing is recorded. */
  | { kind: "aborted" };

/** Runs one review and writes its row. A Critic that gives no answer is a verdict, never a throw. */
export async function runCritic(ctx: FeatureContext, request: ReviewRequest): Promise<Reviewed> {
  const { tree, change } = request;
  const { session, quest } = request.state;
  const startedAt = ctx.now();
  const answer = await ask(ctx, request);
  if (answer.kind === "aborted") return { kind: "aborted" };
  const review = reviewOf(request, answer);
  const again =
    answer.kind === "submitted" ? answer.value.defects.length - review.defects.length : 0;
  const failure = failureOf(answer, ctx.config.critic.timeoutMs);
  const read =
    change.kind === "ok"
      ? { from: change.from, lines: change.stat.totalAdded + change.stat.totalDeleted }
      : {};
  const ts = ctx.now();
  await ctx.trace.append({
    kind: "review",
    ts,
    session,
    quest,
    mode: "review",
    verdict: review.verdict,
    blocking: defectLines(review, "blocking").length,
    minor: defectLines(review, "minor").length,
    ...(again > 0 ? { settled: again } : {}),
    ms: Math.max(0, ts - startedAt),
    tree,
    ...read,
    ...(answer.model === undefined ? {} : { model: answer.model }),
    ...(failure === undefined ? {} : { detail: failure }),
  });
  return { kind: "reviewed", review, failure };
}

/**
 * Leaves out what the user has let through before, which the Critic only numbers. A number counts for
 * a defect in the same file alone: a wrong one would hide a defect that nobody has judged, and without
 * one the user is asked once more.
 */
function reviewOf(
  { state, tree, fixMinors }: ReviewRequest,
  answer: HelperResult<ReviewSubmit>
): Review {
  if (answer.kind !== "submitted") return { tree, verdict: "error", defects: [] };
  const defects = answer.value.defects.flatMap(({ settled: number = 0, ...defect }) =>
    state.settled[number - 1]?.path === defect.path ? [] : [defect]
  );
  const has = (severity: Defect["severity"]) => defects.some((one) => one.severity === severity);
  const verdict = has("blocking") ? "fix" : "ship";
  return { tree, verdict, defects, ...(fixMinors && has("minor") ? { fixMinors } : {}) };
}

async function ask(
  ctx: FeatureContext,
  { state, change, signal }: ReviewRequest
): Promise<HelperResult<ReviewSubmit>> {
  const { model, timeoutMs } = ctx.config.critic;
  const message =
    change.kind === "ok" ? await criticMessage(ctx.root, state, change, { signal }) : change;
  // An abort kills git, which then reads as failed.
  if (message.kind === "failed") return signal.aborted ? { kind: "aborted" } : message;
  return ctx.host.createHelper({
    parent: { id: state.session },
    agent: AGENT.critic,
    prompt: message.text,
    ...(model === undefined ? {} : { model }),
    permissions: CRITIC_PERMISSIONS,
    submit: {
      description: "Report the defects you found, the blocking ones first, or an empty list.",
      schema: submitSchema(state),
      maxInvalid: 2,
    },
    timeoutMs,
    signal,
  });
}

function failureOf(answer: HelperResult<unknown>, timeoutMs: number): string | undefined {
  if (answer.kind === "timedOut") return `it ran past ${timeoutMs} ms`;
  return answer.kind === "failed" ? answer.reason : undefined;
}

export type ReviewOnce = (request: ReviewRequest) => Promise<Reviewed>;

/**
 * Runs a review of the quest, stores it and posts its notice. Two pushes at once, or a push and its
 * PR command, share one, also when it has ended since the second read its `state`.
 */
export function createReviewOnce(ctx: ModuleContext): ReviewOnce {
  const share = createShare<Reviewed>();
  return (request) => {
    const { state, tree, signal } = request;
    const { session, quest } = state;
    return share(JSON.stringify([session, quest]), signal, async () => {
      const latest = await ctx.runner.read(session);
      // Also one of another commit: a new one could go past the cap, and `state` doesn't know of it.
      const ended = latest && (reviewOn(latest, tree) ?? latest.reviews[state.reviews.length]);
      if (ended) return { kind: "reviewed", review: ended, failure: undefined };
      const reviewed = await runCritic(ctx, request);
      if (reviewed.kind === "aborted") return reviewed;
      const { review, failure } = reviewed;
      await ctx.runner.update(session, (now) =>
        now.quest === quest ? addReview(now, review) : now
      );
      const notice = reviewNotice(review, failure);
      // After an interrupt, a notice would restart the run the user stopped.
      if (notice && !signal.aborted) await ctx.host.postNotice({ id: session }, notice);
      return reviewed;
    });
  };
}

// `ask` on OpenCode: a form in the session, answered by the user or closed (#5, #6).
import type { Answer, Question, SessionRef } from "@omh/core";
import type { Plugin } from "@opencode/plugin";
import { z } from "zod";
import { METADATA } from "../metadata";
import type { Listen } from "./events";

type Forms = Pick<Plugin.Context["session"]["form"], "create" | "get" | "cancel">;

/** The one field of OMH's form. */
const FIELD = "answer";

const DISMISSED: Answer = { kind: "dismissed" };

const FormAnswerSchema = z.record(z.string(), z.unknown());

export type Ask = (
  session: SessionRef,
  question: Question,
  options: { signal: AbortSignal }
) => Promise<Answer>;

/**
 * Resolves on the form's `form.replied` or `form.cancelled`. When `signal` aborts first, the form is
 * cancelled: the host leaves an abandoned form pending, which would keep `hasOpenQuestion` true.
 */
export function createAsk(forms: Forms, listen: Listen): Ask {
  return async (session, question, { signal }) => {
    if (signal.aborted) return DISMISSED;
    let formID: string | undefined;
    let settle = (_: Answer) => {};
    const settled = new Promise<Answer>((resolve) => {
      settle = resolve;
    });
    // Listening before the form exists, so its answer cannot pass unseen.
    const release = await listen((event) => {
      if (event.data.sessionID !== session.id || !("id" in event.data)) return;
      if (event.data.id !== formID) return;
      if (event.type === "form.replied") settle(answerOf(question, event.data.answer));
      if (event.type === "form.cancelled") settle(DISMISSED);
    });
    const abort = () => settle(DISMISSED);
    signal.addEventListener("abort", abort, { once: true });
    try {
      // An abort while the listener was added fired no listener of ours.
      if (signal.aborted) return DISMISSED;
      const form = await forms.create({
        sessionID: session.id,
        // `opencode run` cancels the form and exits 1, and this is all its error says (host check).
        title: `OMH: ${question.title}`,
        metadata: METADATA,
        fields: [
          {
            key: FIELD,
            // Where the host's own question tool puts it: the web app draws no form's title (#126).
            description: question.text,
            type: "string",
            required: true,
            custom: true,
            options: question.options.map((option) => ({ value: option.id, label: option.label })),
          },
        ],
      });
      formID = form.id;
      const { state } = await forms.get({ sessionID: session.id, formID });
      if (state.status === "answered") settle(answerOf(question, state.answer));
      if (state.status === "cancelled") settle(DISMISSED);
      const answer = await settled;
      if (signal.aborted) await forms.cancel({ sessionID: session.id, formID }).catch(() => {});
      return answer;
    } finally {
      signal.removeEventListener("abort", abort);
      await release();
    }
  };
}

/** A chosen option's value is its id; anything else the user typed is a text answer. */
function answerOf(question: Question, answer: unknown): Answer {
  const value = FormAnswerSchema.safeParse(answer).data?.[FIELD];
  if (typeof value !== "string") return DISMISSED;
  const chosen = question.options.find((option) => option.id === value);
  return chosen ? { kind: "option", id: chosen.id } : { kind: "text", text: value };
}

// The host side of the runner's `ask` effect: one open question per session, which the user's next
// prompt closes, and the notice that carries their answer to the Conductor.
import type { Choice } from "../graph/types";
import type { ScopedHost } from "../host/scope";
import type { Answer, Notice, Question } from "../host/types";

/** A question whose options are the choices `step` reads when the quest leaves `ask` (#12). */
export interface ChoiceQuestion extends Question {
  options: { id: Choice; label: string }[];
}

/** An answer the user gave, rather than closed. */
export type Given = Exclude<Answer, { kind: "dismissed" }>;

export interface Asks {
  /**
   * Asks under `signal` until `close`. `undefined` when no answer came, or when it came after
   * `signal` aborted or `close` closed the question: that answer is dropped.
   */
  ask(session: string, question: ChoiceQuestion, signal: AbortSignal): Promise<Given | undefined>;
  /** Closes the session's open question, if OMH asked one. */
  close(session: string): void;
}

export function createAsks(host: Pick<ScopedHost, "ask">): Asks {
  const open = new Map<string, AbortController>();
  return {
    ask: async (session, question, signal) => {
      open.get(session)?.abort();
      const own = new AbortController();
      open.set(session, own);
      try {
        const answer = await host.ask({ id: session }, question, {
          signal: AbortSignal.any([signal, own.signal]),
        });
        if (signal.aborted || own.signal.aborted || answer.kind === "dismissed") return undefined;
        return answer;
      } finally {
        if (open.get(session) === own) open.delete(session);
      }
    },
    close: (session) => open.get(session)?.abort(),
  };
}

/** A text answer counts as `continue`, and the notice carries it. */
export function choiceOf(answer: Given): Choice | undefined {
  if (answer.kind === "text") return "continue";
  return answer.id === "continue" || answer.id === "stop" ? answer.id : undefined;
}

const LABEL_CHARS = 80;

/** Tells the Conductor what OMH asked and what the user said, since only the user saw the question. */
export function answeredNotice(question: ChoiceQuestion, answer: Given): Notice {
  const { verb, said } = saidOf(question, answer);
  return {
    label: `OMH ▸ you ${verb}: ${firstLine(said)}`,
    text: `OMH asked the user:\n\n${question.text}\n\nThey ${verb}: ${said}`,
  };
}

function saidOf(question: ChoiceQuestion, answer: Given): { verb: string; said: string } {
  const text = answer.kind === "text" ? answer.text.trim() : "";
  if (text !== "") return { verb: "answered", said: text };
  const id = answer.kind === "option" ? answer.id : "continue";
  const option = question.options.find((o) => o.id === id);
  return { verb: "chose", said: option?.label ?? id };
}

/** The first line, cut to `LABEL_CHARS` characters, since a label is one line. */
function firstLine(text: string): string {
  const [line = ""] = text.split(/[\r\n]/);
  const chars = [...line];
  return chars.length > LABEL_CHARS ? `${chars.slice(0, LABEL_CHARS - 1).join("")}…` : line;
}

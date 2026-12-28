// What the probe plugin and the checks agree on: the texts each side looks for, and the row shape.

export const PROBE = {
  conductorName: "Probe — Conductor",
  conductorColor: "#7C4DFF",
  conductorPrompt: "probe-conductor-prompt",
  scoutName: "Probe — Scout",
  /** Subagents that the user wrote: one in the user's config, one in a project's. */
  userAgent: "probe-user-agent",
  projectAgent: "probe-project-agent",
  readTool: "probe_symbols",
  readOutput: "probe-symbols-read",
  refuseMarker: "probe-refuse-me",
  refusal: "OMH host check: refused by onToolBefore.",
  scheduleRefusal: "OMH host check: refused an automation.",
  sessionRefusal: "OMH host check: refused a session call.",
  elsewhere: "probe-in-another-session",
  raiseMarker: "probe-raise-timeout",
  askMarker: "probe-ask-first",
  questionTitle: "the host check asks",
  question: "OMH host check: continue?",
  agentQuestion: "Keep the old name?",
  typedAnswer: "probe-typed-answer",
  tuiReply: "probe-tui-reply",
  pipefailMarker: "probe-pipefail",
  joinMarker: "probe-join",
  failingCommand: "probe-fails",
  commandFailure: "OMH host check: this command fails.",
  notice: "probe-notice-text",
  afterNotice: "probe-saw-notice",
  quietNotice: "probe-quiet-text",
  holdMarker: "probe-hold-first",
  holdMs: 1_500,
  /** A prompt with this is held up by another plugin's hook, after OMH's, for `slowMs`. */
  slowMarker: "probe-slow-prompt",
  slowMs: 300,
  heldNotice: "probe-held-text",
  reviewMarker: "probe-review-first",
  helperPrompt: "probe-helper-prompt",
  criticPrompt: "probe-critic-prompt",
  /** A second model of the config's, which gives it to `explore`. Sessions run on the first. */
  otherModel: "probe-other",
  /** The second model's one effort level. Its requests hold this word. */
  level: "probe-level",
} as const;

/** What one port call saw, as the probe writes it. */
export type Fields = { event: string; session?: string } & { [key: string]: unknown };

/**
 * One line of the probe's output: its fields, the folder that the plugin instance serves, and when the
 * probe wrote it, in epoch ms.
 */
export type Row = Fields & { instance: string; t: number };

/** The system prompt of `userAgent` or `projectAgent`, which only its own requests carry. */
export const promptOf = (agent: string) => `You are ${agent}.`;

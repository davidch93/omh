export type Role = "conductor" | "critic" | "scout";

/** What a person sees for an agent. The persona appears here only, never in an id or a prompt. */
export interface Persona {
  /** `<Character> — <Role>`, with an em dash. */
  readonly name: string;
  readonly color: string;
}

export const CAST: Readonly<Record<Role, Persona>> = {
  conductor: { name: "Headmaster Dumbledore — Conductor", color: "#7C4DFF" },
  critic: { name: "Professor Snape — Critic", color: "#2E7D4F" },
  scout: { name: "Hermione Granger — Scout", color: "#B8860B" },
};

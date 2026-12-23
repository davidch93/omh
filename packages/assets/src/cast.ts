export type Role = "conductor" | "critic" | "scout";

/** Who a text is for. One that a model reads too is for the model. */
export type Reader = "user" | "model";

/** What a person sees for an agent. It never reaches an id, a file name or a text that a model reads. */
export interface Persona {
  readonly character: string;
  /** The role word, which is all that a model reads of the agent. */
  readonly role: string;
  /** `<Character> — <Role>`, with an em dash: the agent's name in the host, whose picker shows the id. */
  readonly name: string;
  readonly color: string;
}

const persona = (character: string, role: string, color: string): Persona => ({
  character,
  role,
  name: `${character} — ${role}`,
  color,
});

export const CAST: Readonly<Record<Role, Persona>> = {
  conductor: persona("Headmaster Dumbledore", "Conductor", "#7C4DFF"),
  critic: persona("Professor Snape", "Critic", "#2E7D4F"),
  scout: persona("Hermione Granger", "Scout", "#B8860B"),
};

/**
 * The agent's name in a sentence: `<Character> (<Role>)` for the user, and `the <Role>` for a model,
 * which takes a persona it reads for its own role (#23).
 */
export function nameOf(agent: Role, reader: Reader): string {
  const { character, role } = CAST[agent];
  return reader === "user" ? `${character} (${role})` : `the ${role}`;
}

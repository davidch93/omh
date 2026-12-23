import conductor from "../prompts/conductor.md" with { type: "text" };
import critic from "../prompts/critic.md" with { type: "text" };
import scout from "../prompts/scout.md" with { type: "text" };

export type { Persona, Reader, Role } from "./cast";
export { CAST, nameOf } from "./cast";

export const PROMPTS = { conductor, critic, scout } as const;

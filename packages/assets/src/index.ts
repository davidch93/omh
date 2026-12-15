import conductor from "../prompts/conductor.md" with { type: "text" };
import critic from "../prompts/critic.md" with { type: "text" };
import diagnose from "../prompts/diagnose.md" with { type: "text" };
import planning from "../prompts/planning.md" with { type: "text" };
import scout from "../prompts/scout.md" with { type: "text" };

export type { Persona, Role } from "./cast";
export { CAST } from "./cast";

export const PROMPTS = { conductor, critic, diagnose, planning, scout } as const;

import fixPr from "../prompts/commands/fix-pr.md" with { type: "text" };
import ship from "../prompts/commands/ship.md" with { type: "text" };
import conductor from "../prompts/conductor.md" with { type: "text" };
import critic from "../prompts/critic.md" with { type: "text" };
import scout from "../prompts/scout.md" with { type: "text" };

export type { Persona, Reader, Role } from "./cast";
export { CAST, nameOf } from "./cast";

export const PROMPTS = { conductor, critic, scout } as const;

/** What each slash command sends, by its name and its file's. */
export const COMMAND_PROMPTS = { ship, "fix-pr": fixPr } as const;

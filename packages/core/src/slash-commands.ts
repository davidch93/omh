// The slash commands OMH brings, each a prompt that the user would otherwise type (#170, #172). Sent, one
// is a prompt to the Conductor like any other, so nothing here reads a quest or raises an event.
import { COMMAND_PROMPTS } from "@omh/assets";
import { AGENT } from "./host/types";
import type { OmhModule } from "./runtime/module";

/**
 * The menu that opens on `/` searches a description too, so each holds the words a user looks for. One
 * named as a command of the host's own, such as `review`, would replace it: a host check holds that.
 */
const COMMANDS = [
  {
    name: "ship",
    description: "Commit, push and open a pull request (PR)",
    prompt: COMMAND_PROMPTS.ship,
  },
  {
    name: "fix-pr",
    description:
      "Get a pull request (PR) ready to merge: answer review comments, fix CI and conflicts",
    prompt: COMMAND_PROMPTS["fix-pr"],
  },
];

/** Nothing parses what the user typed: a number, a URL and a sentence all go in as they are. */
function withTyped(prompt: string, typed: string): string {
  const [text, said] = [prompt.trimEnd(), typed.trim()];
  if (said === "") return text;
  return `${text}\n\nWhat I typed with this command, which wins over the text above: ${said}`;
}

export const slashCommands: OmhModule = {
  name: "slash-commands",
  register: async ({ host }) => {
    for (const { name, description, prompt } of COMMANDS) {
      const text = (typed: string) => withTyped(prompt, typed);
      await host.registerCommand({ name, description, agent: AGENT.conductor, text });
    }
  },
};

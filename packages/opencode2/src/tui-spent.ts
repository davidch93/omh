// Draws what the Critic has spent in a session, next to OpenCode's own `$`, which leaves it out. The sidebar
// has the words, and the prompt's footer a short form, since OpenCode hides the sidebar in a narrow terminal.
import type { Plugin } from "@opencode/plugin/tui";
import { criticSpent } from "./sessions/critic-spent";

/** What OpenCode's TUI hands `import("@opentui/solid")`. */
export type Solid = typeof import("@opentui/solid");

/** As OpenCode writes its own amounts. */
const DOLLARS = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/**
 * Claims both places, and gives what lets go of them. With no amount nothing is there, not even an empty
 * box, which would take room between its neighbours.
 */
export function drawCriticSpent(
  context: Pick<Plugin.Context, "data" | "theme" | "ui">,
  { createElement, effect, insert, setProp }: Solid
): () => void {
  const { data, ui } = context;
  const amountIn = (session: string | undefined) => {
    if (session === undefined) return undefined;
    const usd = criticSpent(session, data.session.get(session)?.metadata);
    return usd === undefined ? undefined : DOLLARS.format(usd);
  };
  const element = (tag: string, ...children: (object | string)[]) => {
    const node = createElement(tag);
    for (const child of children) insert(node, child);
    return node;
  };
  const line = (color: "base" | "muted", child: object | string) => {
    const text = element("text", child);
    // Read here, and not once for all, since the user can switch the theme.
    effect(() => setProp(text, "fg", context.theme.text[color]));
    return text;
  };

  // Each render gives a function, so that the TUI draws again when the amount changes.
  const claims = [
    ui.slot({
      append: "sidebar.content",
      render: (input) => () => {
        const amount = amountIn(input.sessionID);
        if (amount === undefined) return undefined;
        const spent = line("muted", `${amount} spent, not in the $ above`);
        return element("box", line("base", element("b", "Critic")), spent);
      },
    }),
    ui.slot({
      append: "prompt.footer",
      render: (input) => () => {
        const amount = input.showDetails ? amountIn(input.sessionID) : undefined;
        if (amount === undefined) return undefined;
        const spent = line("muted", `+ ${amount} Critic`);
        setProp(spent, "flexShrink", 0);
        return spent;
      },
    }),
  ];
  return () => {
    for (const release of claims) release();
  };
}

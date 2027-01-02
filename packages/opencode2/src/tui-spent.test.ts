import { expect, test } from "bun:test";
import type { Plugin } from "@opencode/plugin/tui";
import { drawCriticSpent, type Solid } from "./tui-spent";

interface Element {
  tag: string;
  props: Record<string, unknown>;
  children: unknown[];
}

/** Keeps what is drawn as plain objects. */
const solid: Solid = {
  createElement: (tag): Element => ({ tag, props: {}, children: [] }),
  insert: (parent, child) => void (parent as Element).children.push(child),
  setProp: (node, name, value) => {
    (node as Element).props[name] = value;
  },
  effect: (fn) => fn(),
};

/** An element as markup, with what a function gives at this moment in its place. */
function markup(drawn: unknown): string {
  if (typeof drawn === "function") return markup(drawn());
  if (drawn === undefined || typeof drawn === "string") return drawn ?? "";
  const { tag, props, children } = drawn as Element;
  const given = Object.entries(props).map(([name, value]) => ` ${name}=${value}`);
  const inside = children.map(markup).join(tag === "box" ? "\n" : "");
  return tag === "box" ? inside : `<${tag}${given.join("")}>${inside}</${tag}>`;
}

/** The TUI with sessions by their metadata, and what it draws in each place. */
function tui(sessions: Record<string, unknown>) {
  const claims = new Map<string, (input: object) => unknown>();
  const context = {
    data: { session: { get: (id: string) => id in sessions && { metadata: sessions[id] } } },
    theme: { text: { base: "base", muted: "muted" } },
    ui: {
      slot: ({ append, render }: { append: string; render: (input: object) => unknown }) => {
        claims.set(append, render);
        return () => claims.delete(append);
      },
    },
  };
  const stop = drawCriticSpent(context as unknown as Plugin.Context, solid);
  const render = (path: string, input: object) => claims.get(path)?.(input);
  return {
    claims,
    stop,
    context,
    sidebar: (sessionID: string) => render("sidebar.content", { sessionID }),
    footer: (sessionID?: string, showDetails = true) =>
      render("prompt.footer", { sessionID, showDetails }),
  };
}

const spent = (session: string, usd: unknown) => ({ omh: { critic: { session, usd } } });

test("says what the Critic has spent in the sidebar, and in short in the prompt's footer", () => {
  const { sidebar, footer } = tui({ ses_1: spent("ses_1", 1234.567) });

  expect(markup(sidebar("ses_1"))).toMatchInlineSnapshot(`
    "<text fg=base><b>Critic</b></text>
    <text fg=muted>$1,234.57 spent, not in the $ above</text>"
  `);
  expect(markup(footer("ses_1"))).toMatchInlineSnapshot(
    `"<text fg=muted flexShrink=0>+ $1,234.57 Critic</text>"`
  );
});

test("draws again what a later review adds", () => {
  const sessions = { ses_1: spent("ses_1", 0.02) };
  const { sidebar, footer } = tui(sessions);
  const [inSidebar, inFooter] = [sidebar("ses_1"), footer("ses_1")];
  sessions.ses_1 = spent("ses_1", 0.04);

  expect(markup(inSidebar)).toContain("$0.04 spent");
  expect(markup(inFooter)).toContain("$0.04 Critic");
});

test("takes the colours of the theme that the user has switched to", () => {
  const { sidebar, context } = tui({ ses_1: spent("ses_1", 0.02) });
  // As on the host, whose context then gives another theme.
  context.theme = { text: { base: "other base", muted: "other muted" } };

  expect(markup(sidebar("ses_1"))).toMatch(/other base.*\n.*other muted/);
});

test("draws nothing without an amount of the session's own, not even an empty box", () => {
  const { sidebar, footer } = tui({
    ses_new: undefined,
    ses_fork: spent("ses_1", 0.02),
    ses_free: spent("ses_free", 0),
    ses_unread: spent("ses_unread", "0.02"),
  });

  for (const session of ["ses_new", "ses_fork", "ses_free", "ses_unread", "ses_not_loaded"]) {
    for (const drawn of [sidebar(session), footer(session)]) {
      expect((drawn as () => unknown)()).toBeUndefined();
    }
  }
});

test("leaves the footer alone where OpenCode shows no details in it, and before there is a session", () => {
  const { footer } = tui({ ses_1: spent("ses_1", 0.02) });

  expect(markup(footer("ses_1", false))).toBe("");
  expect(markup(footer(undefined))).toBe("");
});

test("lets go of both places when the plugin stops", () => {
  const { claims, stop } = tui({});
  expect([...claims.keys()]).toEqual(["sidebar.content", "prompt.footer"]);
  stop();
  expect(claims.size).toBe(0);
});

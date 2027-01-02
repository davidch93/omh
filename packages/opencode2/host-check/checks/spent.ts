// What the Critic has spent in a session, as the TUI shows it next to OpenCode's own `$`.
import { criticSpent } from "../../src/sessions/critic-spent";
import { type Check, expect } from "../check";
import { inactive, until } from "../drive";
import { PROBE } from "../probe";
import { shell } from "../replies";
import { rows, withTools } from "../seen";
import { REQUEST_USD } from "../server";

export const SPENT: readonly Check[] = [
  {
    name: "createHelper: what two helpers spent is in their parent's metadata and in the TUI, in the sidebar or the footer, OpenCode's own amount leaves it out, and a fork copies the first and starts the second at 0 (#235)",
    run: async (env) => {
      const marker = "check:helpers-cost";
      const review = [
        { when: PROBE.helperPrompt, tools: [{ name: "submit", args: { verdict: "ship" } }] },
        { when: marker, ...shell(`echo ${PROBE.reviewMarker}`) },
      ];
      env.model.script(...review, ...review, { when: marker, text: PROBE.tuiReply });
      const session = await env.session();
      await env.client.session.update({ sessionID: session, metadata: { theirs: "kept" } });
      const since = Date.now();
      await env.client.session.prompt({ sessionID: session, text: marker });

      const read = (sessionID = session) => env.client.session.get({ sessionID });
      const helpers = 2 * REQUEST_USD;
      // The last report comes once the helper's session is gone, so after the review.
      await until(
        async () => dollars(criticSpent(session, (await read()).metadata)) === dollars(helpers),
        "the parent's metadata never had what both helpers spent"
      );
      await inactive(env, session);
      const { cost, metadata } = await read();
      expect(metadata?.theirs === "kept", "another plugin's metadata is gone");
      const own = env.model.requests(marker).length * REQUEST_USD;
      expect(
        dollars(cost) === dollars(own),
        `OpenCode says ${dollars(cost)} for requests of ${dollars(own)}: with the helpers' in it, the user would count them twice`
      );
      expect(rows(env, "idle", session, since).length === 1, "the amount started another run");
      const steps = withTools(env, marker);
      expect(steps.length === 3, `the run took ${steps.length} requests, not 3`);
      expect(!steps.some(({ raw }) => raw.includes("usd")), "a model read the amount");

      // This is why the amount names the session that it is for.
      const fork = await read((await env.client.session.fork({ sessionID: session })).id);
      expect(criticSpent(session, fork.metadata) !== undefined, "a fork has no copy of it");
      expect(fork.cost === 0, `a fork starts at ${dollars(fork.cost)}, not at $0.00`);

      const places = [
        { columns: 160, shown: `${dollars(helpers)} spent, not in the $ above` },
        { columns: 120, shown: `+ ${dollars(helpers)} Critic` },
      ];
      for (const { columns, shown } of places) {
        await using tui = env.openTui({ session, columns });
        await until(
          async () => tui.drew(shown),
          `a TUI of ${columns} columns never said "${shown}"`
        );
        // The sum that the user is told to add it to.
        await until(async () => tui.drew(dollars(own)), `it never showed ${dollars(own)}`);
      }
    },
  },
];

const dollars = (usd = 0) => `$${usd.toFixed(2)}`;

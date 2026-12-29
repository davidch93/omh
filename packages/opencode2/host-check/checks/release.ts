// The release under check: whether OMH was tested on it, and what OMH says on one that it wasn't.
import { supportOf } from "../../src/version";
import { type Check, expect } from "../check";
import { inactive, promptConductor, until } from "../drive";
import { PROBE } from "../probe";
import { checks } from "../projects";
import { releaseOf, withTools } from "../seen";
import { ALLOW_ALL } from "../server";

export const RELEASE: readonly Check[] = [
  {
    name: "onUserPrompt, postNotice: on a release that OMH wasn't tested on, the TUI shows that once, above the session's first prompt, and the agent reads both in one request, also when another plugin's hook holds the prompt up (#221)",
    run: async (env) => {
      const release = "99.0.0";
      const setup = { ...checks("true"), untested: release };
      const directory = env.projectUnder("untested", ALLOW_ALL, setup);
      const marker = "check:untested";
      const text = `${marker} ${PROBE.slowMarker}`;
      const replies = [{ text: "first" }, { text: "second" }];
      const { session } = await promptConductor(env, text, directory, ...replies);
      const answered = (count: number) =>
        until(
          async () => withTools(env, marker).length === count,
          `the agent never got prompt ${count}`
        );
      await answered(1);
      await inactive(env, session);
      await env.client.session.prompt({ sessionID: session, text: "probe-next-prompt" });
      await answered(2);
      await inactive(env, session);

      const said = `not been tested on OpenCode ${release}`;
      const alone = env.model.requests(said).filter(({ raw }) => !raw.includes(marker));
      expect(alone.length === 0, "the agent was asked to answer the notice without the prompt");
      const messages = await env.client.session.context({ sessionID: session });
      const kinds = messages.flatMap(({ type }) => (type === "idle" ? [] : [type])).join(" ");
      expect(
        kinds === "synthetic user assistant user assistant",
        `the session holds, in order: ${kinds}`
      );
      await using tui = env.openTui({ session, directory });
      const label = `OMH ! not tested on OpenCode ${release}`;
      await until(async () => tui.drew(label), "the TUI never showed the notice");
    },
  },
  {
    // OMH loads on a newer release, so no other check has to fail there. Without this one, the daily
    // run on npm's `latest` would pass, and nobody would hear that a minor is out.
    name: "OMH was tested on this release: on a newer one this fails until the range in `src/version.ts` has it (#221)",
    run: async (env) => {
      const release = releaseOf(env);
      const { kind } = supportOf(release);
      const next = "docs/how-to/check-an-opencode-release.md says how to widen the range";
      expect(kind === "tested", `OpenCode ${release} is ${kind}: ${next}`);
    },
  },
];

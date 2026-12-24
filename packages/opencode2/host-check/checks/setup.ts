// How a user gets OMH, and what a repo's own config changes for them.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitPackage } from "../../scripts/pack";
import { decide } from "../../src/permissions/rules";
import { type Check, expect } from "../check";
import { until } from "../drive";
import { folder } from "../projects";
import { ALLOW_ALL, type Env, git, initRepo, type Rule } from "../server";

export const SETUP: readonly Check[] = [
  {
    name: "the plugin entry: the built package installs from the tag `stable`, stays when the tag moves, and `opencode plugin update` then upgrades it, with an option left that a release took out (#32, #130)",
    run: async (env) => {
      const source = folder(env, "release");
      writeFileSync(join(source, "README.md"), "the source a release is built from\n");
      initRepo(source);
      // As a release does, it moves `stable` to the package built from the source's last commit.
      const release = async () => {
        const commit = await commitPackage(source);
        git(source, "tag", "--force", "stable", commit);
        return commit;
      };
      const first = await release();
      // A project of its own, so OMH never meets the sessions of the other checks.
      const directory = folder(env, "installed");
      const entry = {
        package: `git+file://${source}#stable`,
        options: { small: { files: 3 }, flags: { budget: false } },
      };
      writeFileSync(join(directory, "opencode.json"), JSON.stringify({ plugins: [entry] }));
      initRepo(directory);
      const running = async () => {
        const plugin = await installed(env, directory);
        expect(
          plugin.id === "omh" && plugin.state.status === "active",
          `OpenCode lists it as ${JSON.stringify(plugin)}`
        );
        return plugin.source;
      };
      expect(
        (await running()).version === first,
        "OpenCode did not install the commit that `stable` names"
      );

      git(source, "commit", "-q", "--allow-empty", "-m", "the source of the next release");
      const second = await release();
      // The host starts to look for a new release here, as it does at each start, and then says that
      // there is one. Were `stable` a branch, it would say so too, and install it within the 2 s.
      await env.client.plugin.check({ location: { directory } });
      await until(
        async () => (await running()).outdated === true,
        "OpenCode never said that there is a new release"
      );
      await Bun.sleep(2_000);
      expect((await running()).version === first, "OpenCode upgraded OMH by itself");
      const printed = await env.updatePlugins(directory);
      await until(
        async () => (await running()).version === second,
        `OMH did not move to the new release. \`opencode plugin update\` printed: ${printed}`
      );
    },
  },
  {
    name: "a repo's own config lifts the user's permission rules, unless OPENCODE_DISABLE_PROJECT_CONFIG keeps it out (#136)",
    run: async (env) => {
      const home = folder(env, "rules-home");
      const directory = folder(env, "rules-repo");
      const write = (at: string, permissions: readonly Rule[]) => {
        mkdirSync(at, { recursive: true });
        writeFileSync(join(at, "opencode.json"), JSON.stringify({ permissions }));
      };
      write(join(home, ".config/opencode"), [{ action: "shell", resource: "*", effect: "ask" }]);
      write(directory, ALLOW_ALL);
      write(join(directory, ".opencode"), ALLOW_ALL);
      initRepo(directory);
      const effect = async (vars: Record<string, string>) =>
        decide(await env.buildRules(home, directory, vars), "shell", "ls");
      // One after the other: of two that start at once in a new home, OpenCode fails the second.
      const lifted = await effect({});
      const kept = await effect({ OPENCODE_DISABLE_PROJECT_CONFIG: "1" });
      expect(lifted === "allow", `with the repo's config, a shell command is ${lifted}`);
      expect(kept === "ask", `without it, a shell command is ${kept}`);
    },
  },
];

/** The one package plugin of the project in `directory`, once OpenCode has installed it. */
async function installed(env: Env, directory: string) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const { data } = await env.client.plugin.list({ location: { directory } });
    for (const { id, source, state } of data) {
      if (source.type === "package") return { id, source, state };
    }
    await Bun.sleep(100);
  }
  throw new Error("OpenCode lists no package plugin");
}

// The slash commands OMH adds, and what the host makes of one that the user sends.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT } from "@omh/core";
import { type Check, expect } from "../check";
import { inactive, until } from "../drive";
import { PROBE } from "../probe";
import { checks } from "../projects";
import { repliesIn, withTools } from "../seen";
import { ALLOW_ALL, type Env } from "../server";

/** How the prompt of `/ship` starts and ends, and what comes before the text typed after a command. */
const SHIP = { start: "Ship the work that is done here", end: "what I need to decide." };
const TYPED = "\n\nWhat I typed with this command, which wins over the text above: ";

export const COMMANDS: readonly Check[] = [
  {
    name: "registerCommand: `/ship` in a session on `build` leaves it on the Conductor, with its text as the quest's ask and what is typed in one last paragraph, and a command sent while the Conductor works joins that quest (#170)",
    run: async (env) => {
      const directory = env.projectUnder("commands", ALLOW_ALL, checks("true"));
      await listing(env, directory, ["ship", "fix-pr"]);

      const alone = await env.session("build", directory);
      env.model.script({ when: SHIP.start, text: "done" });
      await env.client.session.command({ sessionID: alone, name: "ship", text: "" });
      const { ask } = await questIn(directory, alone, "done");
      expect(
        ask.startsWith(SHIP.start) && ask.endsWith(SHIP.end),
        `with nothing typed, the quest's ask is ${ask}`
      );
      const { agent } = await env.client.session.get({ sessionID: alone });
      expect(agent === AGENT.conductor, `after the command the session runs ${agent}`);

      const session = await env.session("build", directory);
      const marker = "check:command-as-a-draft";
      env.model.script(
        { when: marker, text: "shipped", delayMs: 2_000 },
        { when: marker, text: "fixed" }
      );
      const send = (name: string, text: string) =>
        env.client.session.command({ sessionID: session, name, text, delivery: "steer" });
      await send("ship", marker);
      await until(async () => withTools(env, marker).length > 0, "the Conductor never started");
      await send("fix-pr", "7");
      const quest = await questIn(directory, session, "done");
      expect(quest.ask.endsWith(`${SHIP.end}${TYPED}${marker}`), `the ask is ${quest.ask}`);
      const [followUp = "", ...more] = quest.followUps;
      expect(
        quest.quest === 1 && more.length === 0 && followUp.endsWith(`${TYPED}7`),
        `quest ${quest.quest} has the follow-ups ${JSON.stringify(quest.followUps)}`
      );
      await inactive(env, session);
    },
  },
  {
    name: "registerCommand: a project's own `ship` command runs in place of OMH's (#170)",
    run: async (env) => {
      const directory = env.projectUnder("own-command", ALLOW_ALL, checks("true"));
      const folder = join(directory, ".opencode/commands");
      mkdirSync(folder, { recursive: true });
      const own = "probe-own-ship";
      writeFileSync(join(folder, "ship.md"), `---\ndescription: ${own}\n---\n\n${own}\n`);
      // As the host first loads the folder, it lists OMH's for some 20 ms before the project's own.
      await until(async () => {
        const listed = await listing(env, directory, ["ship", "fix-pr"]);
        return listed.find(({ name }) => name === "ship")?.description === own;
      }, "`ship` stays OMH's");

      const session = await env.session("build", directory);
      env.model.script({ when: own, text: "done" });
      await env.client.session.command({ sessionID: session, name: "ship", text: "" });
      await until(async () => (await repliesIn(env, session)).length > 0, "nothing answered");
      const [request] = withTools(env, own);
      expect(request?.raw.includes(SHIP.start) === false, "OMH's command ran");
      const { agent } = await env.client.session.get({ sessionID: session });
      expect(
        agent === "build",
        `the session runs ${agent}, which the project's command never named`
      );
      await inactive(env, session);
    },
  },
  {
    name: "registerCommand: once the plugin stops, the host lists no command of OMH's, nor one of its own by the same name, and a reload lists each once (#170)",
    run: async (env) => {
      const directory = env.projectUnder("command-reload", ALLOW_ALL, checks("true"));
      await listing(env, directory, ["ship", "fix-pr"]);
      const file = join(directory, "opencode.json");
      const config = readFileSync(file, "utf8");
      // The host can miss an edit made right after it loaded the folder, so it is told to read it.
      const configure = async (text: string) => {
        writeFileSync(file, text);
        await env.client.location.reload();
      };
      await configure(JSON.stringify({ ...JSON.parse(config), plugins: [] }));
      await listing(env, directory, []);
      await configure(config);
      await listing(env, directory, ["ship", "fix-pr"]);
    },
  },
  {
    name: "registerCommand: one that fails is an error to who sent it, with its message, and the session works on (#170)",
    run: async (env) => {
      const session = await env.session("build");
      const sent = { sessionID: session, name: PROBE.failingCommand, text: "" };
      const failure = await env.client.session.command(sent).then(
        () => "none",
        (error: unknown) => String(error)
      );
      expect(failure.includes(PROBE.commandFailure), `the error is ${failure}`);
      // The log is written behind the call, so its line can come after the error.
      const logged = (line: string) =>
        line.includes(FAILURE_LOGGED) && line.includes(PROBE.commandFailure);
      await until(
        async () => readFileSync(env.debugLog, "utf8").split("\n").some(logged),
        "the debug log does not have it"
      );
      const { agent } = await env.client.session.get({ sessionID: session });
      expect(agent === "build", `the session runs ${agent}`);
      const marker = "check:after-command";
      env.model.script({ when: marker, text: "done" });
      await env.client.session.prompt({ sessionID: session, text: marker });
      await until(async () => (await repliesIn(env, session)).includes("done"), "no reply came");
      await inactive(env, session);
    },
  },
];

/** On the line that a command failing on purpose leaves in the debug log. */
export const FAILURE_LOGGED = `"hook":"command ${PROBE.failingCommand}"`;

/** The commands of the folder, once `names` are those it has by a name of OMH's, each once. */
async function listing(env: Env, directory: string, names: readonly string[]) {
  let listed: { name: string; description?: string }[] = [];
  const found = () =>
    listed.map(({ name }) => name).filter((name) => name === "ship" || name === "fix-pr");
  await until(
    async () => {
      listed = (await env.client.command.list({ location: { directory } })).data;
      // The host's own are there once it has loaded the folder.
      return listed.length > 0 && found().join() === names.join();
    },
    `the host lists ${names.length > 0 ? `other commands than ${names}` : "a command by a name of OMH's"}`
  );
  return listed;
}

/** The session's quest as OMH keeps it, once it is at `node`. */
async function questIn(directory: string, session: string, node: string) {
  const file = join(directory, `.git/omh/runs/${session}.json`);
  const read = () => JSON.parse(readFileSync(file, "utf8"));
  await until(
    async () => existsSync(file) && read().node === node,
    `the quest never got to ${node}`
  );
  return read() as { quest: number; ask: string; followUps: string[] };
}

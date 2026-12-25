import { describe, expect, test } from "bun:test";
import { AGENT, type CommandDef, type UserPrompt } from "@omh/core";
import { logged, type Stub, type StubInvocation, stubHost, stubSession } from "./testing";

const ship: CommandDef = {
  name: "ship",
  description: "Push the work",
  agent: AGENT.conductor,
  text: (typed) => `Ship it. ${typed}`,
};
const build = () => ({ sessions: [stubSession("ses_1", { agent: "build" })] });

/** The user sends `/name` with `sent` in `ses_1`, as the host runs it. */
async function send(stub: Stub, name: string, sent: Partial<StubInvocation> = {}): Promise<void> {
  const command = stub.commands().find((one) => one.name === name);
  if (!command) throw new Error(`Command not found: ${name}`);
  await command.execute({
    sessionID: "ses_1",
    prompt: { text: "as a draft" },
    delivery: "steer",
    ...sent,
  });
}

describe("a command", () => {
  test("is listed with its description until its release, and a second registration lists it once", async () => {
    const { stub, host } = stubHost();
    const listed = () => stub.commands().map(({ name, description }) => [name, description]);

    const release = await host.registerCommand(ship);
    expect(listed()).toEqual([["ship", "Push the work"]]);
    await release();
    expect(listed()).toEqual([]);
    expect(stub.live()).toEqual({});

    await host.registerCommand(ship);
    expect(listed()).toEqual([["ship", "Push the work"]]);
  });

  test("switches the session to its agent, then prompts it with its text, the attachments and the delivery", async () => {
    const { stub, host, lines } = stubHost(build());
    const files = [{ uri: "file:///repo/a.ts", mention: { start: 0, end: 5, text: "@a.ts" } }];
    await host.registerCommand(ship);

    await send(stub, "ship", { prompt: { text: "@a.ts", files }, delivery: "queue" });

    expect(stub.calls).toEqual([
      { method: "session.switchAgent", input: { sessionID: "ses_1", agent: AGENT.conductor } },
      {
        method: "session.prompt",
        input: { sessionID: "ses_1", text: "Ship it. @a.ts", files, delivery: "queue" },
      },
    ]);
    // What the user typed stays out of the log.
    expect(lines).toEqual([{ event: "command", fields: { session: "ses_1", name: "ship" } }]);
  });

  test("reaches `onUserPrompt` as a prompt to its agent", async () => {
    const { stub, host } = stubHost(build());
    const seen: UserPrompt[] = [];
    await host.onUserPrompt(async (prompt) => {
      seen.push(prompt);
    });
    await host.registerCommand(ship);
    stub.onPrompt = async ({ sessionID, text }) => {
      await stub.fire("session:prompt", { sessionID, messageID: "msg_1", prompt: { text } });
    };

    await send(stub, "ship");

    expect(seen).toMatchObject([{ text: "Ship it. as a draft", agent: AGENT.conductor }]);
  });
});

describe("a command that fails goes on to the host, which tells the user, and is logged", () => {
  const failing = [
    ["the host refuses the switch", {}, "no session ses_1", ["session.switchAgent"]],
    ["the host refuses the prompt", build(), "busy", ["session.switchAgent", "session.prompt"]],
  ] as const;

  test.each(failing)("when %s", async (_, init, message, made) => {
    const { stub, host, lines } = stubHost({ ...init });
    stub.onPrompt = () => {
      throw new Error("busy");
    };
    await host.registerCommand(ship);

    await expect(send(stub, "ship")).rejects.toThrow(message);

    expect(stub.calls.map(({ method }) => method)).toEqual([...made]);
    expect(logged(lines, "error")).toMatchObject([
      { fields: { hook: "command ship", error: expect.stringContaining(message) } },
    ]);
  });

  test("when its text throws, with the session left on its agent", async () => {
    const { stub, host, lines } = stubHost(build());
    const text = () => {
      throw new Error("boom");
    };
    await host.registerCommand({ ...ship, text });

    await expect(send(stub, "ship")).rejects.toThrow("boom");

    expect(stub.calls).toEqual([]);
    expect(logged(lines, "error")).toHaveLength(1);
  });
});

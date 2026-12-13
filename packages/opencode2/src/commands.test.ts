import { describe, expect, test } from "bun:test";
import { commandFailure } from "./commands";
import { logged, stubHost, stubSession } from "./testing";

describe("a command", () => {
  test("shows its reply as the command's failure, which starts no turn", async () => {
    const { stub, host } = stubHost({ sessions: [stubSession("ses_1")] });
    const seen: [unknown, string][] = [];
    await host.registerCommand(
      { name: "map", description: "Show the quest map" },
      async (s, args) => {
        seen.push([s, args]);
        return "build → review → ship";
      }
    );
    const [command] = stub.commands();
    expect(command).toMatchObject({ name: "map", description: "Show the quest map" });
    await expect(
      command?.execute({ sessionID: "ses_1", prompt: { text: " now " } })
    ).rejects.toThrow("build → review → ship");
    expect(seen).toEqual([[{ id: "ses_1" }, "now"]]);
  });

  test("an empty reply shows nothing", async () => {
    const { stub, host } = stubHost({ sessions: [stubSession("ses_1")] });
    await host.registerCommand({ name: "quiet", description: "q" }, async () => "");
    const [command] = stub.commands();
    await expect(command?.execute({ sessionID: "ses_1", prompt: { text: "" } })).resolves.toBe(
      undefined
    );
  });

  test("a handler that throws is logged, and the user sees that the command failed", async () => {
    const { stub, host, lines } = stubHost({ sessions: [stubSession("ses_1")] });
    await host.registerCommand({ name: "broken", description: "b" }, async () => {
      throw new Error("boom");
    });
    const [command] = stub.commands();
    await expect(command?.execute({ sessionID: "ses_1", prompt: { text: "" } })).rejects.toThrow(
      commandFailure("broken")
    );
    expect(logged(lines, "error").map((line) => line.fields?.hook)).toEqual(["/broken"]);
  });

  test("the failure's wording", () => {
    expect(commandFailure("map")).toMatchInlineSnapshot(
      `"OMH: /map failed. With OMH_DEBUG=1, the debug log says why."`
    );
  });

  test("its release removes it", async () => {
    const { stub, host } = stubHost();
    const release = await host.registerCommand({ name: "map", description: "m" }, async () => "");
    await release();
    expect(stub.commands()).toEqual([]);
  });
});

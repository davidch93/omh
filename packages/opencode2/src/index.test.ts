import { expect, test } from "bun:test";
import { gitRepo, tempDir } from "@omh/core/testing";
import manifest from "../package.json";
import plugin from "./index";
import { createStub, stubSession } from "./testing";
import { supportOf } from "./version";

test("the plugin is omh, and takes only its types from OpenCode's package", () => {
  expect(plugin.id).toBe("omh");
  // Types only, of one release that OMH is tested on: the host provides the package at run time.
  expect(supportOf(manifest.devDependencies["@opencode/plugin"]).kind).toBe("tested");
  // The host check drives OpenCode with the client of the same release.
  expect(manifest.devDependencies["@opencode/client"]).toBe(
    manifest.devDependencies["@opencode/plugin"]
  );
  expect(manifest.dependencies).not.toHaveProperty("@opencode/plugin");
});

test("on an OpenCode that OMH refuses, setup fails before it registers anything", async () => {
  await using repo = await gitRepo();
  const stub = createStub({ directory: repo.path, version: "3.0.0" });
  const error = await plugin.setup(stub.context).catch((e: Error) => e);
  expect(supportOf("3.0.0")).toEqual({ kind: "refused", reason: (error as Error).message });
  expect(stub.live()).toEqual({});
  expect(stub.calls).toEqual([]);
});

test("setup starts OMH in the plugin's location, and its cleanup stops it", async () => {
  await using repo = await gitRepo();
  const stub = createStub({ directory: repo.path, options: { fix: { maxRounds: 2 } } });
  const stop = await plugin.setup(stub.context);
  expect(stub.live()).not.toEqual({});
  await stop();
  expect(stub.live()).toEqual({});
});

test.each([
  ["2.7.0", []],
  ["2.8.0", [expect.stringContaining("not tested on OpenCode 2.8.0")]],
])(
  "on OpenCode %s OMH loads, and with a session's first prompt it says %j",
  async (version, says) => {
    await using repo = await gitRepo();
    const sessions = [stubSession("ses_1", { agent: "conductor" })];
    const stub = createStub({ directory: repo.path, version, sessions });
    const stop = await plugin.setup(stub.context);
    await stub.fire("session:prompt", {
      sessionID: "ses_1",
      messageID: "msg_1",
      prompt: { text: "add a file" },
    });
    const posted = stub.callsOf("session.synthetic") as { description: string }[];
    expect(posted.map(({ description }) => description)).toEqual(says);
    await stop();
  }
);

test("outside a git repo setup registers nothing and resolves", async () => {
  await using dir = await tempDir();
  const stub = createStub({ directory: dir.path });
  const stop = await plugin.setup(stub.context);
  expect(stub.live()).toEqual({});
  expect(stub.calls).toEqual([]);
  await stop();
});

test("invalid options reject with one line", async () => {
  await using repo = await gitRepo();
  const stub = createStub({ directory: repo.path, options: { fix: { maxRounds: -1 } } });
  const error = await plugin.setup(stub.context).catch((e: Error) => e);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).not.toContain("\n");
  expect((error as Error).message).toContain("fix.maxRounds");
});

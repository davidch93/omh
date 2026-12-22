import { expect, test } from "bun:test";
import { gitRepo, tempDir } from "@omh/core/testing";
import manifest from "../package.json";
import plugin from "./index";
import { createStub } from "./testing";
import { hostRefusal } from "./version";

test("the plugin is omh, and takes only its types from OpenCode's package", () => {
  expect(plugin.id).toBe("omh");
  // Types only, of one release that OMH loads on: the host provides the package at run time.
  expect(hostRefusal(manifest.devDependencies["@opencode/plugin"])).toBeUndefined();
  // The host check drives OpenCode with the client of the same release.
  expect(manifest.devDependencies["@opencode/client"]).toBe(
    manifest.devDependencies["@opencode/plugin"]
  );
  expect(manifest.dependencies).not.toHaveProperty("@opencode/plugin");
});

test("on an OpenCode outside the supported range setup fails before it registers anything", async () => {
  await using repo = await gitRepo();
  const stub = createStub({ directory: repo.path, version: "3.0.0" });
  const error = await plugin.setup(stub.context).catch((e: Error) => e);
  expect((error as Error).message).toBe(hostRefusal("3.0.0") as string);
  expect(stub.live()).toEqual({});
  expect(stub.calls).toEqual([]);
});

test("setup starts OMH in the plugin's location, and its cleanup stops it", async () => {
  await using repo = await gitRepo();
  const stub = createStub({ directory: repo.path, options: { fix: { maxRounds: 2 } } });
  const stop = await plugin.setup(stub.context);
  expect(typeof stop).toBe("function");
  await stop();
  expect(stub.live()).toEqual({});
});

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

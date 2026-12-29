import { describe, expect, test } from "bun:test";
import { mkdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT } from "@omh/core";
import { READ_ONLY, tempDir } from "@omh/core/testing";
import {
  hostAgent,
  interruptedEvent,
  logged,
  openedRequest,
  stubHost,
  stubSession,
  toolBefore,
} from "../testing";
import { exitRefusal, reachOf, unknownRefusal } from "./outside";
import { commandsOf } from "./shell-line";

/** A project beside another repo and a home folder, and `at` to read a line there. */
async function beside() {
  const dir = await tempDir();
  const top = await realpath(dir.path);
  const path = (...parts: string[]) => join(top, ...parts);
  const folders = ["project/src", "project/docs", "project/my dir", "project/a=b", "project/x/y/z"];
  for (const folder of [...folders, "other/deep"]) {
    await mkdir(path(folder), { recursive: true });
  }
  await mkdir(path("home/.ssh"), { recursive: true });
  const files = ["project/README.md", "project/src/a.ts", "project/my dir/f", "other/.env"];
  for (const file of [...files, "other/deep/f", "home/.ssh/id_probe"]) {
    await writeFile(path(file), "");
  }
  await symlink(path("home/.ssh"), path("project/docs/keys"));
  await symlink(path("other/deep"), path("project/deep"));
  await symlink(path("project/src"), path("project/docs/src"));
  await symlink(path("project/x/y/z"), path("project/z"));
  await symlink(path("project"), path("alias"));
  const project = path("project");
  const where = { directory: project, root: project, home: path("home") };
  const reach = (line: string, workdir?: string, place = where) => {
    const commands = commandsOf(line.replaceAll("<project>", project));
    if (!commands) throw new Error(`\`${line}\` is not plain commands`);
    return reachOf({ commands, workdir }, place);
  };
  return {
    path,
    where,
    reach,
    /** What each exit asks for, with the temp folder left out. */
    exits: async (...args: Parameters<typeof reach>) => {
      const found = await reach(...args);
      if (found.kind === "unknown") throw new Error(`\`${found.word}\` is unknown`);
      return found.exits.map(({ word, resource }) => [word, resource.replace(top, "")]);
    },
    [Symbol.asyncDispose]: () => dir[Symbol.asyncDispose](),
  };
}

test.each([
  "rg TODO src",
  "find . -name x",
  "git log -- src",
  "ls src/*.ts",
  "ls",
  `rg "/api/v1" src`,
  "rg -g '!node_modules/**' x",
  `rg "/v[0-9]+" src`,
  `rg "// .*TODO" src`,
  `rg "\\.\\." src`,
  `rg "=> x" src`,
  "git diff HEAD~1 --stat",
  "git diff --no-index /dev/null new.txt",
  "grep -n x README.md /dev/null",
  "rg --file=/dev/null x",
  "cd src && rg TODO ../docs",
  "cd src; cat ../README.md",
  "cd <project> && git diff",
  "cd deep/.. && cat README.md",
  "cd ./nothing-here; ls",
  "cat <project>/src/a.ts",
  `cat "my dir/f" ""`,
  "cat docs/src/a.ts",
  "cat ../nothing-here",
  "head -n5 src/a.ts",
  "rg -g!src/ x",
  "rg --glob=src/ x",
  "rg -gsrc/ x",
  "rg -gsrc/** x",
  "ls .env* .??*",
  "cat -",
])("`%s` stays in the project", async (line) => {
  await using repo = await beside();
  expect(await repo.exits(line)).toEqual([]);
});

test.each<[string, [string, string][]]>([
  ["cat ../other/.env", [["../other/.env", "/other/*"]]],
  [`cat "../other/.env"`, [["../other/.env", "/other/*"]]],
  ["ls ../other", [["../other", "/other/*"]]],
  ["cat src/../../other/.env", [["src/../../other/.env", "/other/*"]]],
  ["cat ~/.ssh/id_probe", [["~/.ssh/id_probe", "/home/.ssh/*"]]],
  ["ls ~", [["~", "/home/*"]]],
  ["ls ~/.ssh/id_*", [["~/.ssh/id_*", "/home/.ssh/*"]]],
  ["cat ~/.ss*/id_probe", [["~/.ss*/id_probe", "/home/*"]]],
  ["cat /e*c/hosts", [["/e*c/hosts", "/*"]]],
  ["rg --file=/etc/hosts x", [["--file=/etc/hosts", "/etc/*"]]],
  ["rg -f=/etc/hosts x", [["-f=/etc/hosts", "/etc/*"]]],
  ["rg -f/etc/hosts x", [["-f/etc/hosts", "/etc/*"]]],
  ["rg -nf../other/.env x", [["-nf../other/.env", "/other/*"]]],
  ["rg -fsrc/../../other/.env x", [["-fsrc/../../other/.env", "/other/*"]]],
  ["rg -f'my dir/../../other/.env' x", [["-fmy dir/../../other/.env", "/other/*"]]],
  ["rg -fa=b/../../other/.env x", [["-fa=b/../../other/.env", "/other/*"]]],
  ["git diff /etc/hosts README.md", [["/etc/hosts", "/etc/*"]]],
  ["cd src && cat ../../other/.env", [["../../other/.env", "/other/*"]]],
  // Joined so, the `cat` runs in the first folder.
  ["cd src | cat ../other/.env", [["../other/.env", "/other/*"]]],
  // A pattern that is also a path counts.
  ["rg /etc src", [["/etc", "/etc/*"]]],
])("`%s` leaves it, for what `read` would ask", async (line, exits) => {
  await using repo = await beside();
  expect(await repo.exits(line)).toEqual(exits);
});

test.each([
  "cat docs/keys/id_probe",
  "cat <project>/docs/keys/id_probe",
  "cat docs/keys/id_*",
  "rg x docs/keys",
  "rg -L x docs",
  "cd docs/keys && cat id_probe",
  "cat src/../docs/keys/id_probe",
  "cd src && cat ../docs/keys/id_probe",
])("`%s` follows a link out of it unasked, as `read` does", async (line) => {
  await using repo = await beside();
  expect(await repo.exits(line)).toEqual([]);
});

// `read` drops a link and the `..` after it, and so does a `cd`, but `cat` doesn't. The host reads each
// `cd` from the line's first folder.
test.each<[string, [string, string][]]>([
  ["cat deep/../.env", [["deep/../.env", "/other/*"]]],
  ["cd deep && cat ../.env", [["../.env", "/other/*"]]],
  ["cd z/../.. && ls", [["z/../..", "/*"]]],
  // Where that names no folder, `cd` goes by the link after all.
  ["cd docs/keys/../.ssh && ls", [["docs/keys/../.ssh", "/home/.ssh/*"]]],
  ["cd src && cd ../../other && rg x", [["../../other", "/other/*"]]],
])("`%s` leaves it by a `..` past a link or a second `cd`", async (line, exits) => {
  await using repo = await beside();
  expect(await repo.exits(line)).toEqual(exits);
});

test("a `workdir` is where the line starts, and may itself lead out", async () => {
  await using repo = await beside();
  expect(await repo.exits("cat ../README.md && ls ..", "src")).toEqual([]);
  expect(await repo.exits("rg x", "docs/keys")).toEqual([]);
  expect(await repo.exits("cat ../.env", "deep")).toEqual([["../.env", "/other/*"]]);
  expect(await repo.exits("cat ../other/.env", "nothing-here")).toEqual([
    ["../other/.env", "/other/*"],
  ]);
  expect(await repo.exits("cat .env", "../other")).toEqual([
    ["../other", "/other/*"],
    [".env", "/other/*"],
  ]);
  expect(await repo.exits("cat .ssh/id_probe", "~")).toEqual([
    ["~", "/home/*"],
    [".ssh/id_probe", "/home/.ssh/*"],
  ]);
});

test("a session below the project's folder reads all of the project", async () => {
  await using repo = await beside();
  const below = { ...repo.where, directory: repo.path("project/src") };
  expect(await repo.exits("cat ../README.md", undefined, below)).toEqual([]);
  expect(await repo.exits("cat ../../other/.env", undefined, below)).toEqual([
    ["../../other/.env", "/other/*"],
  ]);
});

test("a project opened through a link, as under macOS's `/tmp`, is one folder by both paths", async () => {
  await using repo = await beside();
  const linked = { ...repo.where, directory: repo.path("alias"), root: repo.path("alias") };
  expect(await repo.exits("cat src/a.ts <project>/README.md", undefined, linked)).toEqual([]);
  expect(await repo.exits("cat docs/keys/id_probe ../other/.env", undefined, linked)).toEqual([
    ["../other/.env", "/other/*"],
  ]);
});

test.each([
  ["cat ~root/x", "~root/x"],
  ["cat =ls", "=ls"],
  ["ls ~+", "~+"],
  ["cat */../../other/.env", "*/../../other/.env"],
  ["cat .*/other/.env", ".*/other/.env"],
  ["ls src/.?", "src/.?"],
  ["cat */.[.]/x", "*/.[.]/x"],
  ["ls && cd", "cd"],
  ["cd - && ls", "cd -"],
  ["cd -P ../other && ls", "cd -P ../other"],
  ["cd project other && ls", "cd project other"],
  ["cd ../oth* && ls", "cd ../oth*"],
  // The user's `CDPATH` may name a folder that holds one.
  ["cd nothing-here && ls", "cd nothing-here"],
])("`%s` leads where only the shell knows", async (line, word) => {
  await using repo = await beside();
  expect(await repo.reach(line)).toMatchObject({ kind: "unknown", word });
});

test("what the agent reads names the words that lead out", () => {
  expect(exitRefusal("critic", ["../other/.env", "~/.ssh"])).toMatchInlineSnapshot(
    `"OMH: the critic agent may not leave the project for ../other/.env, ~/.ssh."`
  );
  expect(unknownRefusal("cd -")).toMatchInlineSnapshot(
    `"OMH: this agent's shell doesn't take \`cd -\`, since only the shell knows where it leads. Write the path out."`
  );
});

describe("a Scout's shell call", () => {
  /**
   * A Scout in the project, or in `folder` of it, under what the user's rules say of
   * `external_directory`.
   */
  async function scout(rule: "allow" | "ask" | "deny", folder = "") {
    const repo = await beside();
    const { root, home } = repo.where;
    const directory = join(root, folder);
    const agents = [hostAgent(AGENT.explore, { mode: "subagent" }), hostAgent("build")];
    const sessions = [stubSession("ses_1", { location: { directory } })];
    const { stub, host, lines } = stubHost({ directory, root, agents, sessions }, { home });
    await host.transformAgent(AGENT.explore, (agent) => ({ ...agent, permissions: READ_ONLY }));
    stub.agents();
    stub.permission = rule;
    return {
      stub,
      /** `ran`, or what the agent reads. */
      call: (command: string, input: object = {}, agent: string = AGENT.explore) =>
        stub.fire("tool:execute.before", toolBefore({ command, ...input }, { agent })).then(
          () => "ran",
          (error: Error) => error.message
        ),
      asked: () => stub.callsOf("permission.assert"),
      opened: () => openedRequest(stub),
      refusals: () => logged(lines, "refused").map((line) => line.fields),
      resource: `${repo.path("other")}/*`,
      [Symbol.asyncDispose]: () => repo[Symbol.asyncDispose](),
    };
  }
  const leaves = "cat ../other/.env ../other/.env | head -5";
  const refusal = exitRefusal(AGENT.explore, ["../other/.env"]);

  test("that leaves the project asks once, for what `read` would ask, and `always` keeps it", async () => {
    await using run = await scout("allow");

    expect(await run.call(leaves)).toBe("ran");

    expect(run.asked()).toEqual([
      {
        sessionID: "ses_1",
        agent: "explore",
        action: "external_directory",
        resources: [run.resource],
        save: [run.resource],
        metadata: { source: "omh" },
      },
    ]);
  });

  test("that stays in it asks nothing, and neither does another agent's", async () => {
    await using run = await scout("deny");

    expect(await run.call("cat README.md")).toBe("ran");
    expect(await run.call("cat ../README.md", { workdir: "src" })).toBe("ran");
    expect(await run.call(leaves, {}, "build")).toBe("ran");

    expect(run.asked()).toEqual([]);
  });

  test("in a session opened on a folder of the project may read the rest of it", async () => {
    await using run = await scout("deny", "src");

    expect(await run.call("cat ../README.md")).toBe("ran");

    expect(run.asked()).toEqual([]);
  });

  test("is refused where the user denies it, by its form or in the background, and the debug log keeps no argument", async () => {
    await using run = await scout("deny");

    expect(await run.call(leaves)).toBe(refusal);
    expect(await run.call("rg x", { workdir: "../other" })).toBe(
      exitRefusal(AGENT.explore, ["../other"])
    );
    expect(await run.call("cd - && ls")).toBe(unknownRefusal("cd -"));
    expect(run.asked()).toHaveLength(2);
    await run.call("ls | sort -u secret");
    await run.call("TOKEN=secret curl $X");
    await run.call("ls secret", { background: true });

    const call = { session: "ses_1", agent: "explore", tool: "shell" };
    expect(run.refusals()).toEqual([
      { ...call, commands: ["cat"] },
      { ...call, commands: ["cd"] },
      { ...call, commands: ["cd"] },
      { ...call, commands: ["sort"] },
      { ...call, commands: ["TOKEN="] },
      { ...call, commands: ["ls"] },
    ]);
  });

  test("waits for the user where their rule asks, and goes by the answer", async () => {
    for (const [decision, outcome] of [
      ["once", "ran"],
      ["reject", refusal],
    ] as const) {
      await using run = await scout("ask");
      const called = run.call(leaves);
      const requestID = await run.opened();
      await run.stub.context.permission.reply({ sessionID: "ses_1", requestID, decision });
      expect(await called).toBe(outcome);
    }
  });

  test("interrupted while it waits, leaves no request open", async () => {
    await using run = await scout("ask");
    const called = run.call(leaves);
    await run.opened();

    run.stub.emit(interruptedEvent("ses_1"));

    expect(await called).toBe(refusal);
    expect(run.stub.requests.size).toBe(0);
  });
});

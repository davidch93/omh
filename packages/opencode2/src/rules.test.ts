import { describe, expect, test } from "bun:test";
import { CRITIC_PERMISSIONS, READ_ONLY } from "@omh/core/testing";
import {
  agentRules,
  closes,
  decide,
  helperRules,
  LINE_REFUSAL,
  lineRefusal,
  matches,
  type Rule,
  refusal,
} from "./rules";
import { commandsOf } from "./shell-line";

describe("the host's wildcard", () => {
  test.each([
    ["git log", "git log *", true],
    ["git log --oneline", "git log *", true],
    ["git logs", "git log *", false],
    ["git log", "git log", true],
    ["git log -p", "git log", false],
    ["echo hi > out.txt", "*>*", true],
    ["src/a.ts", "src/*", true],
    ["a.ts", "?.ts", true],
    ["ab.ts", "?.ts", false],
    ["a+b(c)", "a+b(c)", true],
    ["line one\nline two", "line *", true],
  ])("%j against %j is %p", (value, pattern, expected) => {
    expect(matches(value, pattern)).toBe(expected);
  });
});

test("the last rule that matches decides, and no match decides nothing", () => {
  const rules = [
    { action: "shell", resource: "*", effect: "deny" as const },
    { action: "shell", resource: "git log *", effect: "allow" as const },
  ];
  expect(decide(rules, "shell", "git log")).toBe("allow");
  expect(decide(rules, "shell", "git push")).toBe("deny");
  expect(decide(rules, "edit", "a.ts")).toBeUndefined();
});

describe("an agent's rules", () => {
  test("an edit deny becomes an edit deny", () => {
    expect(agentRules({ edit: "deny" })).toEqual([
      { action: "edit", resource: "*", effect: "deny" },
    ]);
  });

  test("a shell allowlist denies the shell, allows each command, then denies the patterns", () => {
    expect(agentRules({ shell: { allow: ["git log", "rg"], deny: ["* --output*"] } })).toEqual([
      { action: "shell", resource: "*", effect: "deny" },
      { action: "shell", resource: "git log *", effect: "allow" },
      { action: "shell", resource: "rg *", effect: "allow" },
      { action: "shell", resource: "*>*", effect: "deny" },
      { action: "shell", resource: "* --output*", effect: "deny" },
    ]);
  });

  test("a denied subagent is the only one it adds a rule for", () => {
    const rules = agentRules({ subagents: { deny: ["general"] } });
    expect(rules).toEqual([{ action: "subagent", resource: "general", effect: "deny" }]);
    expect(decide(rules, "subagent", "mine")).toBeUndefined();
  });

  test("a field left out adds no rule", () => {
    expect(agentRules({})).toEqual([]);
    expect(agentRules({ shell: "allow" })).toEqual([
      { action: "shell", resource: "*", effect: "allow" },
    ]);
  });
});

describe("an action the rules close", () => {
  const all = { action: "*", resource: "*" };
  /** The order the host gives a Scout's: its defaults, the agent's own, what it may use, OMH's. */
  const scout = [
    { ...all, effect: "allow" as const },
    { ...all, effect: "deny" as const },
    { action: "shell", resource: "*", effect: "allow" as const },
    { action: "read", resource: "*", effect: "allow" as const },
    { action: "read", resource: "*.env", effect: "ask" as const },
    ...agentRules(READ_ONLY),
  ];

  test.each([
    "execute",
    "edit",
    "subagent",
    "docs_lookup",
    "automation_create",
    "opencode_worktree_create",
  ])("%s has no resource left for a Scout", (action) => {
    expect(closes(scout, action)).toBe(true);
  });

  // The permission check judges what they open, such as `git log` and not `git push`.
  test.each(["read", "shell"])("%s is open to a Scout", (action) => {
    expect(closes(scout, action)).toBe(false);
  });

  test.each(["allow", "ask"] as const)(
    "one path under `%s` after a deny of all opens it",
    (effect) => {
      const denied = agentRules({ edit: "deny" });
      expect(closes(denied, "edit")).toBe(true);
      const planFile = { action: "edit", resource: ".opencode/plan/*", effect };
      expect(closes([...denied, planFile], "edit")).toBe(false);
    }
  );

  test("a deny of some resources closes nothing, and neither do no rules", () => {
    expect(closes([{ action: "shell", resource: "*>*", effect: "deny" }], "shell")).toBe(false);
    expect(closes([], "execute")).toBe(false);
  });
});

describe("a helper's rules", () => {
  test("deny everything but reading, searching, submit and the allowed shell", () => {
    expect(helperRules({ edit: "deny", shell: { allow: ["git diff"] } })).toEqual([
      { action: "*", resource: "*", effect: "deny" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "glob", resource: "*", effect: "allow" },
      { action: "grep", resource: "*", effect: "allow" },
      { action: "submit", resource: "*", effect: "allow" },
      { action: "shell", resource: "git diff *", effect: "allow" },
      { action: "shell", resource: "*>*", effect: "deny" },
    ]);
  });

  test("a denied shell adds no shell rule", () => {
    const rules = helperRules({ edit: "deny", shell: "deny" });
    expect(decide(rules, "shell", "ls")).toBe("deny");
    expect(decide(rules, "edit", "a.ts")).toBe("deny");
    expect(decide(rules, "read", "a.ts")).toBe("allow");
  });
});

describe("a refusal", () => {
  const rules = agentRules({ shell: { allow: ["git log", "git diff"] } });

  test("names each command the rules refuse", () => {
    expect(refusal("critic", "shell", ["git log", "git push", "rm -rf x"], rules)).toBe(
      "OMH: the critic agent may not run git push, rm -rf x."
    );
  });

  test("names the action and resources for another tool", () => {
    expect(refusal("plan", "edit", ["src/a.ts"], agentRules({ edit: "deny" }))).toBe(
      "OMH: the plan agent may not use edit on src/a.ts."
    );
  });

  test("names the agent it may not start", () => {
    expect(
      refusal(
        "conductor",
        "subagent",
        ["general"],
        agentRules({ subagents: { deny: ["general"] } })
      )
    ).toBe("OMH: the conductor agent may not start general.");
  });

  test("is undefined when the rules refuse nothing", () => {
    expect(refusal("critic", "shell", ["git log -p", "git diff"], rules)).toBeUndefined();
  });
});

const refusedLine = (line: string, rules: readonly Rule[]) => {
  const commands = commandsOf(line);
  return commands ? lineRefusal("critic", commands, rules) : { message: LINE_REFUSAL };
};

describe("a line under an allowlist", () => {
  const rules = helperRules(READ_ONLY);
  const refused = (line: string) => refusedLine(line, rules)?.message;

  test.each([
    "git diff HEAD~1 -- src/a/b.ts | head -50",
    "cd src && git log --oneline; ls",
    "cat a/b/c",
    "find /opt/lib -name a",
    "git diff HEAD -- a/b/c",
    `rg "foo$" src # where it ends`,
    "gh issue view 3",
    "gh issue view 3 --comments | head -50",
    "gh issue view 3 -R owner/repo --json title,body",
    "gh pr view 4 --comments",
  ])("%j runs", (line) => {
    expect(refused(line)).toBeUndefined();
  });

  // Each could run a program or write a file.
  test.each([
    ["export GIT_EXTERNAL_DIFF='touch a'; git diff", "export GIT_EXTERNAL_DIFF=touch a"],
    ["PATH=evil; ls", "PATH=evil"],
    ["for PATH in evil; do ls; done", "for PATH in evil, do ls, done"],
    ["find . -ex''ec touch a \\;", "find . -exec touch a ;"],
    ["rg --hostname-bin ./evil x", "rg --hostname-bin ./evil x"],
  ])("%j is refused, by what it does", (line, named) => {
    expect(refused(line)).toBe(`OMH: the critic agent may not run ${named}.`);
  });

  test.each([
    "gh issue view 1 -R host/a/b",
    "gh issue view 1 -cR host/a/b",
    "gh issue view 1 --repo=host/a/b",
    "gh issue view https://host/a/b/issues/1",
    "gh pr view https://host/a/b/pull/1",
    "gh issue view 1 -R git@host:a/b",
    "gh pr view 1 --repo=git@host:a%2Fb",
    "GH_HOST=host gh issue view 1",
    "GH_HOST=host; gh issue view 1",
    "export GH_HOST=host; gh issue view 1 -R a/b",
    "H=host/a/b; gh issue view 1 -R $H",
    "gh issue view 1 -R $(cat a)",
  ])("%j names another host, and is refused", (line) => {
    expect(refused(line)).toStartWith("OMH: ");
  });

  test.each([
    "gh issue view 3 --web",
    "gh issue view 3 -w",
    "gh issue view 3 -cw",
    `gh issue view 3 "--web"`,
    "gh issue edit 3",
    "gh pr comment 4",
    "gh api repos/a/b",
  ])("%j does more than read, and is refused", (line) => {
    expect(refused(line)).toStartWith("OMH: the critic agent may not run gh ");
  });

  test.each(["find / -name a", "find ~ -name a", "find ~/ -name a | head -5"])(
    "%j searches the whole disk, and is refused",
    (line) => {
      expect(refused(line)).toStartWith("OMH: the critic agent may not run find ");
    }
  );

  test("a refusal keeps each command's name for the debug log", () => {
    expect(refusedLine("git log | sort -u && gh api secret", rules)).toMatchObject({
      commands: ["sort", "gh"],
    });
  });

  test("the wording for a line OMH can't read says which lines run", () => {
    expect(LINE_REFUSAL).toMatchInlineSnapshot(
      `"OMH: this agent's shell runs plain commands only, joined by \`|\`, \`&&\`, \`||\`, \`;\` or a newline. It takes no redirect, variable, \`$(…)\`, loop or subshell, and a \`{\` only in quotes."`
    );
  });
});

describe("a `.env` file under the Critic's rules", () => {
  const rules = helperRules(CRITIC_PERMISSIONS);

  test.each<[string, Rule["effect"]]>([
    [".env", "deny"],
    [".env.local", "deny"],
    ["sub/.env", "deny"],
    ["prod.env", "deny"],
    [".env.example", "allow"],
    ["src/env.ts", "allow"],
  ])("`read` on %s: %s", (path, effect) => {
    expect(decide(rules, "read", path)).toBe(effect);
  });

  test.each([
    ["cat .env", "cat .env"],
    ["cat ./.env", "cat ./.env"],
    ["cat sub/.env.local", "cat sub/.env.local"],
    [`cat ".env"`, "cat .env"],
    ["cat '.env'", "cat .env"],
    ["head -5 sub/.env | cat", "head -5 sub/.env"],
    ["tail sub/.env", "tail sub/.env"],
    // The Critic's `read` opens this one.
    ["cat .env.example", "cat .env.example"],
  ])("%s is refused", (line, named) => {
    expect(refusedLine(line, rules)?.message).toBe(`OMH: the critic agent may not run ${named}.`);
  });

  test.each([
    "grep process.env src/a.ts",
    String.raw`rg "process\.env\.KEY" src`,
    String.raw`git log -G'import\.meta\.env'`,
    String.raw`rg -n '\.env' src`,
  ])("%s searches for the name, and runs", (line) => {
    expect(refusedLine(line, rules)).toBeUndefined();
  });

  // The security page names these.
  test.each([
    "cat .e*",
    "cat prod.env",
    "git show HEAD:.env",
    "grep KEY sub/.env",
    "grep -r KEY .",
    "rg --hidden KEY",
  ])("%s can show what one holds, and runs", (line) => {
    expect(refusedLine(line, rules)).toBeUndefined();
  });

  test("a Scout's rules close none, so the host's decide", () => {
    const scout = agentRules(READ_ONLY);
    expect(decide(scout, "read", ".env")).toBeUndefined();
    expect(refusedLine("cat .env", scout)).toBeUndefined();
  });
});

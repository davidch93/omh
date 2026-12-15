import { describe, expect, test } from "bun:test";
import { agentRules, decide, helperRules, matches, refusal } from "./rules";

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

  test("a list of subagents denies starting any other", () => {
    const rules = agentRules({ subagents: ["explore"] });
    expect(rules).toEqual([
      { action: "subagent", resource: "*", effect: "deny" },
      { action: "subagent", resource: "explore", effect: "allow" },
    ]);
    expect(decide(rules, "subagent", "general")).toBe("deny");
    expect(agentRules({ subagents: [] })).toEqual([
      { action: "subagent", resource: "*", effect: "deny" },
    ]);
  });

  test("a field left out adds no rule", () => {
    expect(agentRules({})).toEqual([]);
    expect(agentRules({ shell: "allow" })).toEqual([
      { action: "shell", resource: "*", effect: "allow" },
    ]);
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
      refusal("conductor", "subagent", ["general"], agentRules({ subagents: ["explore"] }))
    ).toBe("OMH: the conductor agent may not start general.");
  });

  test("is undefined when the rules refuse nothing", () => {
    expect(refusal("critic", "shell", ["git log -p", "git diff"], rules)).toBeUndefined();
  });
});

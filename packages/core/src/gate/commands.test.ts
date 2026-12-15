import { describe, expect, test } from "bun:test";
import { checkAlone, matches, splitCommands } from "./commands";

test.each([
  ["bun run check", ["bun run check"]],
  ["a && b || c; d | e |& f", ["a", "b", "c", "d", "e", "f"]],
  ["bun dev & bun run check", ["bun dev", "bun run check"]],
  ["bun run check &", ["bun run check"]],
  ["a\nb", ["a", "b"]],
  ["a;; b;", ["a", "b"]],
  ["  ", []],
])("%j splits into its commands", (line, commands) => {
  expect(splitCommands(line)).toEqual(commands);
});

test.each([
  [
    'git commit -m "fix; then git push" && git push',
    ['git commit -m "fix; then git push"', "git push"],
  ],
  ["echo 'a | b && c' | wc -l", ["echo 'a | b && c'", "wc -l"]],
  ['echo "say \\"a; b\\"" ; ls', ['echo "say \\"a; b\\""', "ls"]],
  ["echo a\\;b", ["echo a\\;b"]],
  ["echo 'it\\' ; ls", ["echo 'it\\'", "ls"]],
])("a separator quoted or escaped splits nothing: %j", (line, commands) => {
  expect(splitCommands(line)).toEqual(commands);
});

test.each([
  ["bun run check 2>&1 | tail -40", ["bun run check 2>&1", "tail -40"]],
  ["bun run check &>/dev/null", ["bun run check &>/dev/null"]],
  ["echo oops >&2", ["echo oops >&2"]],
  ["read line <&3", ["read line <&3"]],
])("an & in a redirection splits nothing: %j", (line, commands) => {
  expect(splitCommands(line)).toEqual(commands);
});

const CHECK = "bun run check";
const repo = { cwd: "/repo", root: "/repo" };

test.each([
  ["bun run check", "bun run check"],
  ["  bun  run check 2>&1", "bun run check"],
  ["cd /repo && bun run check 2>&1 | tail -40", "bun run check"],
  ["cd '/my repo' && bun run check >/dev/null | tail -n 5", "bun run check"],
  ["scripts/check.sh --all", "scripts/check.sh --all"],
])("%j runs %j", (command, check) => {
  expect(checkAlone(command)).toBe(check);
});

describe("matches", () => {
  test.each([
    [CHECK, "plain"],
    ["  bun   run\tcheck ", "plain"],
    ["cd /repo && bun run check", "plain"],
    ['cd "/repo/" && bun run check', "plain"],
    ["cd . && bun run check", "plain"],
    ["bun run check 2>&1", "plain"],
    ["bun run check >/dev/null 2>&1", "plain"],
    ["bun run check 2>&1 | tail -40", "piped"],
    ["bun run check | tail -n 40", "piped"],
    ["bun run check 2>&1|tail -c 2000", "piped"],
    ["cd /repo && bun run check 2>&1 | tail", "piped"],
  ])("%j counts, %s", (command, form) => {
    expect(matches(command, CHECK, repo)).toBe(form as "plain" | "piped");
  });

  test.each([
    "cd sub && bun run check",
    "cd /elsewhere && bun run check",
    "bun run check | head -40",
    "bun run check | grep FAIL",
    "bun run check | tail -f",
    "bun run check | tail -F",
    "bun run check | tail --follow",
    "bun run check | tail -40 | sh",
    "bun run check; echo done",
    "bun run check || true",
    "bun run check &",
    'bash -c "bun run check"',
    "bun run check:unit",
    "bun run check\nrm -rf dist",
  ])("%j does not count", (command) => {
    expect(matches(command, CHECK, repo)).toBe(false);
  });

  test("a leading cd counts into the root by either of its names", () => {
    const linked = { cwd: "/var/repo", root: "/private/var/repo" };
    expect(matches("cd /private/var/repo && bun run check", CHECK, linked)).toBe("plain");
    expect(matches("cd /var/repo && bun run check", CHECK, linked)).toBe("plain");
  });

  test("checkMatch accepts a whole wrapper command, and nothing chained to it", () => {
    const options = { ...repo, checkMatch: String.raw`\./scripts/check\.sh.*` };
    expect(matches("./scripts/check.sh --fast", CHECK, options)).toBe("plain");
    expect(matches("./scripts/check.sh 2>&1 | tail -20", CHECK, options)).toBe("piped");
    expect(matches(CHECK, CHECK, options)).toBe("plain");
    for (const line of [
      "./scripts/check.sh; rm -rf dist",
      "./scripts/check.sh && git push",
      "./scripts/check.sh || true",
      "./scripts/check.sh $(rm -rf dist)",
      "echo ./scripts/check.sh",
    ]) {
      expect(matches(line, CHECK, options)).toBe(false);
    }
  });
});

import { describe, expect, test } from "bun:test";
import { checkAlone, endsInTail, matches, splitCommands, wordsOf } from "./commands";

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
  ["echo $'it\\'s; ok' ; ls", ["echo $'it\\'s; ok'", "ls"]],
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

test.each([
  [
    "git commit -F - <<'EOF'\nfix: don't drop it\n\ngit push\nEOF\ngit push",
    ["git commit -F - <<'EOF'", "git push"],
  ],
  ['cat <<-EOF | sh && ls\n\techo "hi\n\tEOF\n', ["cat <<-EOF", "sh", "ls"]],
  [
    `git commit -m "$(cat <<'EOF'\nfix: the "a" isn't b\nEOF\n)" && git push`,
    [`git commit -m "$(cat <<'EOF'\n)"`, "git push"],
  ],
  ["cat <<< 'EOF'\nls\nEOF", ["cat <<< 'EOF'", "ls", "EOF"]],
])("a heredoc's body is left out: %j", (script, commands) => {
  expect(splitCommands(script)).toEqual(commands);
});

test.each([
  ["# Let's push; now\ngit push", ["git push"]],
  ["ls # it's fine && rm x\npwd", ["ls", "pwd"]],
  ["ls;# it's fine\npwd", ["ls", "pwd"]],
  ["# a backslash joins nothing here \\\npwd", ["pwd"]],
  ["echo a#b && ls", ["echo a#b", "ls"]],
])("a comment is left out: %j", (script, commands) => {
  expect(splitCommands(script)).toEqual(commands);
});

test("a backslash at a line's end joins it to the next", () => {
  expect(splitCommands("cd x && \\\n  git push \\\n  -u")).toEqual(["cd x", "git push    -u"]);
});

test.each([
  ["git  push -u origin x", ["git", "push", "-u", "origin", "x"]],
  ["(cd x", ["cd", "x"]],
  ["git push) 2>&1", ["git", "push", "2", "&1"]],
  ["git push>push.log", ["git", "push", "push.log"]],
  ["{ git push", ["git", "push"]],
  ["do git push", ["git", "push"]],
  ["if ! git push", ["git", "push"]],
  ["done", ["done"]],
  ["A=1 B='x y' git push", ["git", "push"]],
  ["A=1", []],
  [
    `git -C "my repo" -c user.name='A B' a\\ b`,
    ["git", "-C", "my repo", "-c", "user.name=A B", "a b"],
  ],
  ["echo $'it\\'s (ok)' b", ["echo", "it\\'s (ok)", "b"]],
])("the words of %j", (command, words) => {
  expect(wordsOf(command)).toEqual(words);
});

test.each([
  ["git push 2>&1 | tail -5", true],
  ["git push|tail", true],
  ["cd x && git push | tail -n 5", true],
  ["git push |\n  tail -5 # the summary\n", true],
  ["(cd x && git push | tail -5)", true],
  ['gh pr create --body "a | b" | tail -1', true],
  ["git fetch || git push | tail -5", true],
  ["git push", false],
  ["git push; tail -5", false],
  ["git push || tail -5", false],
  ["git push | tail -5; git status", false],
  ["git push | tail -f", false],
  ["git push | tail -5 push.log", false],
  ["git push | head -5", false],
  ["git push | tee push.log | tail -5", false],
  ["git push | cat; tail -5", false],
  ["git log | head -1 && git push | tail -5", false],
  ['gh pr create --body "a | tail -5"', false],
])("%j ends in a pipe into tail, its only one: %j", (line, ends) => {
  expect(endsInTail(line)).toBe(ends);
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

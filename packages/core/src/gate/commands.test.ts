import { describe, expect, test } from "bun:test";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../proc";
import { tempDir } from "../testing";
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
  ["bun run check", "plain", "bun run check"],
  ["  bun  run check 2>&1", "plain", "bun run check"],
  ["cd /repo && bun run check 2>&1 | tail -40", "piped", "bun run check"],
  ["cd '/my repo' && bun run check >/dev/null | tail -n 5", "piped", "bun run check"],
  ["scripts/check.sh --all", "plain", "scripts/check.sh --all"],
  ["bun lint && bun test | tail -5", "piped", "bun lint && bun test"],
  ["sed -i '' s/a/b/ a.ts\nbun  run check 2>&1 | grep -E 'a|b' | head -5", "last", "bun run check"],
] as const)("%j, which counts as %s, runs %j", (command, form, check) => {
  expect(checkAlone(command, form)).toBe(check);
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

  /** Beam's and Kafka's are the Conductor's own, from the pilot (#69). */
  const LAST = [
    './check 2>&1 | grep -E "BUILD|ERROR|SUCCESS|FAIL"',
    "sed -i.bak 's#<v>1</v>#<v>2</v>\\n  <!-- a | b -->#' a.xml\nsed -i.bak 's/8/21/' a.xml\n./check 2>&1 | grep -E \"ERROR|BUILD\" | head -20",
    './check 2>&1 | grep -v "^x" | tail -40',
    "./check | egrep -c BUILD",
    "./check | tail -40 | head -5",
    "cat > a.py <<'EOF'\nprint('a | b'); exit\nEOF\n./check 2>&1 | tail -5",
    "echo a; ./check",
    "echo a && ./check 2>&1 | tail -5",
    "false || echo a; ./check | tail -5 # the summary",
  ];

  test.each(LAST)("%j counts as a line that ends in the check", (line) => {
    expect(matches(line, "./check", repo)).toBe("last");
  });

  test.each([
    ["the check may be skipped", "true || ./check | tail -5"],
    ["the check may be skipped", "true ||\n./check | grep BUILD"],
    ["the check may be skipped", "if false\nthen\n./check\nfi"],
    ["the check is only defined", "f() {\n./check\n}"],
    ["its exit code is hidden", "./check | tail -5; echo rc=$?"],
    ["its exit code is hidden", "./check | grep BUILD || true"],
    ["its exit code is hidden", "echo a; ! ./check"],
    ["it is left running", "./check | grep BUILD &"],
    ["another command still runs beside it", "bun gen & ./check | tail -5"],
    ["pipefail could stop the line before it", "git log | head -1 && ./check | tail -5"],
    ["ksh reads a coprocess, not a pipe", "./check |& tail -5"],
    ["the check is cut short", "./check | head -40"],
    ["the check is cut short", "./check | grep -q BUILD"],
    ["the check is cut short", "./check | grep -Em1 BUILD"],
    ["the check is cut short", "./check | grep --max-count=1 BUILD"],
    ["a filter writes a file", "./check | grep BUILD > check.log"],
    ["a filter writes a file", "./check | tee check.log"],
    ["a filter runs its input", "./check | grep rm | sh"],
    ["it runs elsewhere", "echo a; cd sub; ./check | tail -5"],
    ["it runs elsewhere", "{ cd sub; ls; }; ./check | tail -5"],
    ["its shell ends first", "exit 0; ./check"],
    ["its shell is changed", "export CI=1; ./check"],
    ["its shell is changed", "PATH=/elsewhere; ./check"],
    ["its shell is changed", "./check() { true; }; ./check"],
    ["it is not the check", "echo a; ./check --fast | tail -5"],
    ["it is not the check", "cat <<EOF\n./check\nEOF"],
  ])("when %s, the line does not count: %j", (_, line) => {
    expect(matches(line, "./check", repo)).toBe(false);
  });

  /** The shells of `hasPipefail` that this machine has. */
  const shells = ["bash", "zsh", "ksh"].filter((shell) => Bun.which(shell) !== null);

  test.each(shells)(
    "under pipefail, %s exits 0 for a line that counts only if the check passed",
    async (shell) => {
      await using dir = await tempDir();
      const exits = async (line: string, exit: number) => {
        await writeFile(join(dir.path, "a.xml"), "<v>1</v>\n");
        await writeFile(join(dir.path, "check"), `#!/bin/sh\necho BUILD\nexit ${exit}\n`);
        await chmod(join(dir.path, "check"), 0o755);
        const ran = await run([shell, "-c", `set -o pipefail; ${line}`], {
          cwd: dir.path,
          timeoutMs: 10_000,
        });
        return ran.exitCode;
      };
      for (const line of LAST) {
        expect([line, await exits(line, 0)]).toEqual([line, 0]);
        expect([line, await exits(line, 3)]).not.toEqual([line, 0]);
      }
    }
  );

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

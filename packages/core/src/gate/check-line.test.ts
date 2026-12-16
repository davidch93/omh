import { describe, expect, test } from "bun:test";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../proc";
import { tempDir } from "../testing";
import { checkAlone, matches } from "./check-line";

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
    "git diff | grep x | head -5; ./check 2>&1 | tail -5",
    "for f in a b; do echo $f | grep a; done\nif true; then echo a | grep a; fi; ./check | tail -5",
    "echo $(date) `date`; ./check | grep -A 3 -i build 2>&1",
    "cat <<-'A' <<B > a.txt\n\tit's\n\tA\n  B\nB\n./check | tail -5",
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
    ["pipefail could stop the line before it", "{ git log | head -1; } && ./check | tail -5"],
    ["pipefail could change what runs", "git log | head -1 || git pull; ./check"],
    ["pipefail could change what runs", "if git log | grep -q a; then git pull; fi; ./check"],
    ["pipefail could change what runs", "if test a && ls | grep -q a; then ls; fi; ./check"],
    ["its exit code is another command's", "echo $(date; ./check | tail -1)"],
    ["its exit code is another command's", "echo `date; ./check | grep BUILD`"],
    ["its exit code is another command's", "cat <(date; ./check | tail -1)"],
    ["a heredoc swallows it", "cat > a.py <<'EOF'\nprint()\n  EOF\n./check 2>&1 | tail -5"],
    ["a heredoc swallows it", "cat > a.py <<EOF\nprint()\nEOF \n./check"],
    ["a heredoc swallows it", "cat <<-EOF\n\ta\n  EOF\n./check | grep BUILD"],
    ["a heredoc swallows it", "cat <<A <<B\na\nA\nb\n B\n./check"],
    ["a heredoc swallows it", "cat > a.sh <<EOF\nls \\\nEOF\n./check | tail -5"],
    ["zsh takes it for a loop's body", "for f in; ./check"],
    ["zsh takes it for a loop's body", "repeat 0\n./check | tail -5"],
    ["zsh takes it for a loop's body", "while false && ./check"],
    ["ksh reads a coprocess, not a pipe", "./check |& tail -5"],
    ["ksh reads a coprocess, not a pipe", "echo a |& grep a; ./check | tail -5"],
    ["the check is cut short", "./check | head -40"],
    ["the check is cut short", "./check | grep -q BUILD"],
    ["the check is cut short", "./check | grep -Em1 BUILD"],
    ["the check is cut short", "./check | grep --max-count=1 BUILD"],
    ["the check is cut short", "./check | grep BUILD README.md"],
    ["a filter writes a file", "./check | grep BUILD > check.log"],
    ["a filter writes a file", "./check | tee check.log"],
    ["a filter runs its input", "./check | grep rm | sh"],
    ["it runs elsewhere", "echo a; cd sub; ./check | tail -5"],
    ["it runs elsewhere", "{ cd sub; ls; }; ./check | tail -5"],
    ["it runs elsewhere", "cat > a <<EOF && \\\ncd sub\nx\nEOF\n./check"],
    ["it runs elsewhere", "chdir sub; ./check"],
    ["its shell ends first", "exit 0; ./check"],
    ["its shell ends first", "2>/dev/null exit 0; ./check"],
    ["its shell ends first", "&>a.log exit 0; ./check"],
    ["its shell ends first", "$(echo exit) 0; ./check"],
    ["its shell ends first", "case a in (a) exit 0;; esac; ./check | tail -5"],
    ["its shell is changed", "export CI=1; ./check"],
    ["its shell is changed", "PATH=/elsewhere; ./check"],
    ["its shell is changed", "PATH+=:/elsewhere; ./check"],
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

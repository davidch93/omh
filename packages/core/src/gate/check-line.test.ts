import { describe, expect, test } from "bun:test";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { run } from "../proc";
import { gitRepo, tempDir } from "../testing";
import { countedRun, endsInCheck } from "./check-line";

const CHECK = "bun run check";
const repo = { cwd: "/repo", root: "/repo" };

/** `line` with a check of two commands. It counts wherever a check of one does, and nowhere else (#115). */
const JOINT = "./lint && ./check";
const joint = (line: string) => line.replaceAll("./check", JOINT);

/** The shells of `hasPipefail` that this machine has. */
const shells = ["bash", "zsh", "ksh"].filter((shell) => Bun.which(shell) !== null);

test.each([
  ["bun run check", "plain", "bun run check"],
  ["  bun  run check 2>&1", "plain", "bun run check"],
  ["cd /repo && bun run check 2>&1 | tail -40", "piped", "bun run check"],
  ["cd /repo\nbun run check 2>&1 | tail -40", "piped", "bun run check"],
  ["cd '/my repo' && bun run check >/dev/null | tail -n 5", "piped", "bun run check"],
  ["scripts/check.sh --all", "plain", "scripts/check.sh --all"],
  ["bun lint && bun test | tail -5", "piped", "bun lint && bun test"],
  ["sed -i '' s/a/b/ a.ts\nbun  run check 2>&1 | grep -E 'a|b' | head -5", "last", "bun run check"],
] as const)("%j, which counts as %s, runs %j", (command, form, check) => {
  const root = command.includes("/my repo") ? "/my repo" : "/repo";
  expect(countedRun(command, check, { cwd: root, root })).toEqual({ form, check });
});

test.each([
  ["cd web && npm test", "plain"],
  ["cd web && npm test 2>&1 | tail -20", "piped"],
  ["set -o pipefail; cd web && npm test | tail", "piped"],
  ["cd /repo && cd web && npm test", "plain"],
  ["bun gen; cd web && npm test 2>&1 | grep fail", "last"],
] as const)("a check that starts with a cd of its own counts in %j, as %s", (line, form) => {
  const check = "cd web && npm test";
  expect(countedRun(line, check, repo)).toEqual({ form, check });
  // The same `cd` before another check leaves the root.
  expect(countedRun(line, "npm test", repo)).toBeUndefined();
});

test.each(["cd api && npm test", "npm test", "cd web; npm test", "cd api; cd web && npm test"])(
  "a check that starts with a cd of its own does not count in %j",
  (line) => {
    expect(countedRun(line, "cd web && npm test", repo)).toBeUndefined();
  }
);

test.each([
  "./lint &&\n./check",
  "./lint && # style\n  ./check | tail -5",
  "./lint && \\\n  ./check 2>&1 | tail -5",
  "./lint \\\n  && ./check",
])("a check of two commands counts over two lines, as in %j", (line) => {
  expect(countedRun(line, JOINT, repo)).toEqual({ form: "last", check: JOINT });
});

test.each([
  "./check",
  "./lint",
  "./check && ./lint",
  "./lint; ./check",
  "./lint\n./check",
  "./lint || ./check",
  "./lint & ./check",
  "./lint | ./check",
  "./lint && echo a && ./check",
  "./lint && ./check --fast",
  "./lint --fix && ./check",
  "./lint | tail -5 && ./check",
  "! ./lint && ./check",
  "echo a | ./lint && ./check",
])("a check of two commands does not count in %j", (line) => {
  expect(countedRun(line, JOINT, repo)).toBeUndefined();
});

describe("countedRun", () => {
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
    ["cd /repo; bun run check", "plain"],
    ["cd /repo/ ;bun run check", "plain"],
    ["cd /repo&&bun run check", "plain"],
    ["cd /repo\n\nbun run check 2>&1 | tail -5", "piped"],
  ])("%j counts, %s", (command, form) => {
    expect(countedRun(command, CHECK, repo)?.form).toBe(form as "plain" | "piped");
  });

  test.each([
    "cd sub && bun run check",
    "cd /elsewhere && bun run check",
    "cd sub; bun run check",
    "cd /elsewhere\nbun run check",
    "cd sub;/repo; bun run check",
    "cd /repo;; bun run check",
    "cd /repo & bun run check",
    "cd /repo \\\nbun run check",
    "cd ~/..; bun run check",
    "cd ~/.. && bun run check",
    'cd "$DIR/.." && bun run check',
    'cd "`pwd`/.."\nbun run check',
    "cd {a/b,c}/../.. && bun run check",
    "cd **/a/../.. && bun run check",
    "cd ?/.. && bun run check",
    "cd [a]/.. && bun run check",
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
    expect(countedRun(command, CHECK, repo)).toBeUndefined();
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
    "cd /repo\n./check 2>&1 | grep -E 'BUILD|Tests run' | grep -v findbugs | tail -3",
  ];

  test.each(LAST)("%j counts as a line that ends in the check", (line) => {
    expect(countedRun(line, "./check", repo)).toEqual({ form: "last", check: "./check" });
    expect(countedRun(joint(line), JOINT, repo)).toEqual({ form: "last", check: JOINT });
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
    ["it runs elsewhere", "D=/tmp/clone; cd $D && ./check 2>&1 | tail -20; git log --oneline"],
    ["it runs elsewhere", "git clone -q . /tmp/clone && cd /tmp/clone && ./check | tail -20"],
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
    expect(countedRun(line, "./check", repo)).toBeUndefined();
    expect(countedRun(joint(line), JOINT, repo)).toBeUndefined();
  });

  test.each(shells)(
    "under pipefail, %s exits 0 for a line that counts only if the check passed",
    async (shell) => {
      /** Those of `lines` that exit 0, beside a `check` and a `lint` that exit as given. */
      const passing = async (lines: string[], check: number, lint: number) => {
        await using dir = await tempDir();
        for (const [name, exit] of Object.entries({ check, lint })) {
          await writeFile(join(dir.path, name), `#!/bin/sh\necho BUILD\nexit ${exit}\n`);
          await chmod(join(dir.path, name), 0o755);
        }
        const passed: string[] = [];
        for (const line of lines) {
          await writeFile(join(dir.path, "a.xml"), "<v>1</v>\n");
          const typed = [shell, "-c", `set -o pipefail; ${line}`];
          const ran = await run(typed, { cwd: dir.path, timeoutMs: 10_000 });
          if (ran.exitCode === 0) passed.push(line);
        }
        return passed;
      };
      const two = LAST.map(joint);
      const lines = [...LAST, ...two];
      const all = [passing(lines, 0, 0), passing(lines, 3, 0), passing(two, 0, 3)];
      expect(await Promise.all(all)).toEqual([lines, [], []]);
    }
  );

  test("a leading cd counts into the root by either of its names", () => {
    const linked = { cwd: "/var/repo", root: "/private/var/repo" };
    for (const line of ["cd /private/var/repo && bun run check", "cd /var/repo && bun run check"]) {
      expect(countedRun(line, CHECK, linked)?.form).toBe("plain");
    }
  });

  test("a leading cd's path ends where the shell ends it", () => {
    const odd = { cwd: "/my;repo", root: "/my;repo" };
    expect(countedRun("cd /my;repo; bun run check", CHECK, odd)).toBeUndefined();
    expect(countedRun("cd '/my;repo'; bun run check", CHECK, odd)?.form).toBe("plain");
  });

  test("checkMatch accepts a whole wrapper command, and nothing chained to it", () => {
    const options = { ...repo, checkMatch: String.raw`\./scripts/check\.sh.*` };
    expect(countedRun("./scripts/check.sh --fast", CHECK, options)?.form).toBe("plain");
    expect(countedRun("./scripts/check.sh 2>&1 | tail -20", CHECK, options)?.form).toBe("piped");
    expect(countedRun(CHECK, CHECK, options)?.form).toBe("plain");
    for (const line of [
      "./scripts/check.sh; rm -rf dist",
      "./scripts/check.sh && git push",
      "./scripts/check.sh || true",
      "./scripts/check.sh $(rm -rf dist)",
      "echo ./scripts/check.sh",
      "./scripts/check.sh \\; git status",
    ]) {
      expect(countedRun(line, CHECK, options)).toBeUndefined();
    }
    // The backslash makes git two more arguments of the check.
    const continued = countedRun("./scripts/check.sh \\\ngit status", CHECK, options);
    expect(continued).toEqual({ form: "last", check: "./scripts/check.sh git status" });
  });
});

describe("a line that starts with the agent's own pipefail", () => {
  test.each([
    ["set -o pipefail; ./check.sh 2>&1 | tail -n 40", "piped"],
    ["set -o pipefail && ./check.sh 2>&1 | tail -n 40", "piped"],
    ["set -o pipefail\n./check.sh 2>&1 | tail -n 40", "piped"],
    ["set -o pipefail; cd /repo && ./check.sh | tail", "piped"],
    ["set -o pipefail; ./check.sh", "piped"],
    ["set -o pipefail; ./check.sh 2>&1 | grep FAIL", "last"],
    ["set -o pipefail; sed -i s/a/b/ a.ts; ./check.sh | tail -5", "last"],
  ] as const)("%j counts as %s, and names the check alone", (line, form) => {
    expect(countedRun(line, "./check.sh", repo)).toEqual({ form, check: "./check.sh" });
  });

  test.each([
    "set -o pipefail; ./check.sh | head -5",
    "set -o pipefail; ./check.sh | tail -5; echo rc=$?",
    "set -o pipefail; ./check.sh || true",
    "set -o pipefail; cd web && ./check.sh",
    "set -o pipefail || ./check.sh",
    "set -o pipefail ./check.sh",
    "set +o pipefail; ./check.sh | tail",
    "set -euo pipefail; ./check.sh | tail -5",
    "echo a; set -o pipefail; ./check.sh | tail -5",
  ])("%j does not count", (line) => {
    expect(countedRun(line, "./check.sh", repo)).toBeUndefined();
  });
});

describe("git commands after the check", () => {
  /** Each line as typed, then as OMH runs it. */
  const JOINED = [
    ["./check 2>&1 | tail -8; git status --short", "./check 2>&1 | tail -8 && git status --short"],
    ["./check && git status --short", "./check && git status --short"],
    ["./check\ngit diff --stat | tail -1\n", "./check && git diff --stat | tail -1"],
    [
      "echo a; ./check;\n\ngit log --format=%s -1;  git show --format=%s",
      "echo a; ./check && { git log --format=%s -1; git show --format=%s; }",
    ],
    [
      "set -o pipefail; ./check | tail -5; git diff",
      "set -o pipefail; ./check | tail -5 && git diff",
    ],
  ] as const;
  const RECORDING = [
    [
      "./check | tail -6 && git add -A && git commit -qm 'a; git b' && git log --format=%s -1",
      "./check | tail -6 && git add -A && git commit -qm 'a; git b' && git log --format=%s -1",
    ],
    [
      "cat > a.py <<'EOF'\nprint('a; b')\nEOF\n./check; git add .; git commit -qm \"it's \\`a\\` | b\n\nc\"",
      "cat > a.py <<'EOF'\nprint('a; b')\nEOF\n./check && { git add .; git commit -qm \"it's \\`a\\` | b\n\nc\"; }",
    ],
    [
      "./check | tail -3; git show nope | tail -1\ngit add -A && git commit -qm a; git log --format=%s -1",
      "./check | tail -3 && { git show nope | tail -1; git add -A && git commit -qm a; git log --format=%s -1; }",
    ],
  ] as const;

  test.each(JOINED)("%j counts, and runs as %j", (line, joined) => {
    const run = { form: "last", records: false } as const;
    expect(countedRun(line, "./check", repo)).toEqual({ ...run, check: "./check", joined });
    const two = countedRun(joint(line), JOINT, repo);
    expect(two).toEqual({ ...run, check: JOINT, joined: joint(joined) });
  });

  test.each(RECORDING)("%j counts as a line that records, and runs as %j", (line, joined) => {
    expect(countedRun(line, "./check", repo)).toMatchObject({ joined, records: true });
  });

  test.each([...JOINED, ...RECORDING])(
    "%j still ends in the check as OMH runs it",
    (line, joined) => {
      for (const run of [line, joined, `set -o pipefail; ${joined}`]) {
        expect(endsInCheck(run, "./check", repo)).toBe(true);
        expect(endsInCheck(joint(run), JOINT, repo)).toBe(true);
      }
    }
  );

  test("count after a check that holds a $(…), or a git command of its own", () => {
    const listing = "lint --files $(git diff --name-only main; git ls-files -o)";
    expect(countedRun(`${listing} | tail -8; git status`, listing, repo)).toMatchObject({
      check: listing,
      joined: `${listing} | tail -8 && git status`,
    });
    const diffing = "bun gen && git diff --exit-code";
    expect(countedRun(diffing, diffing, repo)).toEqual({ form: "plain", check: diffing });
    expect(countedRun(`${diffing}; git add -A`, diffing, repo)).toMatchObject({
      check: diffing,
      joined: `${diffing} && git add -A`,
    });
  });

  test.each([
    ["it may change what the check read", "./check; git stash"],
    ["it may change what the check read", "git stash; ./check; git stash pop"],
    ["it may change what the check read", "./check && git checkout ."],
    ["it may change what the check read", "./check; git add -A; git pull; git status"],
    ["it runs elsewhere", "./check; git -C sub commit -am x"],
    ["it writes a file", "./check; git diff > f"],
    ["it writes a file", "./check; git diff --output=f"],
    ["it writes a file", "./check; git log '--output' f"],
    ["it runs another command", './check; git commit -m "$(./fix)"'],
    ["it runs another command", "./check; git commit -m `./fix`"],
    ["it runs another command", './check; git commit -m "`./fix`"'],
    ["its output goes to another command", "./check; git status | head -5"],
    ["it is left running", "./check; git status &"],
    ["another command is last", "./check; git status; echo $?"],
    ["another command is last", "./check; git status || true"],
    ["another command is last", "{ ./check; git status; }"],
    ["another command is last", "if true; then ./check; git status; fi"],
    ["it is in a subshell", "(./check; git status)"],
    ["it runs only when the check failed", "./check || git status"],
    ["it runs only when the check failed", "./check ||\ngit status"],
    ["it runs beside the check", "./check & git status"],
    ["it runs beside the check", "./check &\ngit status"],
    ["it reads the check's output", "./check |\ngit status"],
    ["the line up to it does not count", "./check | head -5; git status"],
    ["the line up to it does not count", "./check || true; git status"],
    ["the line up to it does not count", "./check; echo a; git status"],
    ["the line up to it does not count", "for f in; ./check; git status"],
    ["the line up to it does not count", "cat <<EOF\na\n EOF\n./check; git status"],
    ["no check ran", "git status; git log"],
    ["the check is quoted", 'echo "a; ./check; git status"'],
    ["the check is quoted", "echo 'a\n./check; git log' 'b'"],
    ["a comment would take in the &&", "./check # all\ngit add -A\ngit commit -m x"],
    ["a comment would take in the &&", "./check # not ./check\ngit commit -m x"],
    ["a heredoc would take in the &&", "cat > a <<EOF && ./check\nx\nEOF\ngit commit -am x"],
    ["a pass with no match would skip it", "./check | grep FAIL; git commit -am x"],
    ["a pass cut short would skip it", "./check | tail -9 | head -2; git commit -am x"],
    ["a failed pipe would skip it", "./check; git show nope | tail -1 && git commit -am x"],
  ])("when %s, the line does not count: %j", (_, line) => {
    expect(countedRun(line, "./check", repo)).toBeUndefined();
    expect(countedRun(joint(line), JOINT, repo)).toBeUndefined();
  });

  /** Runs `line` in a new repo, beside a check that ends in `exit`, and reads what it left. */
  async function runIn(shell: string, line: string, exit: number) {
    await using repo = await gitRepo();
    const file = (name: string) => join(repo.path, name);
    await repo.git("config", "user.name", "OMH");
    await repo.git("config", "user.email", "omh@example.com");
    await repo.git("config", "commit.gpgsign", "false");
    await writeFile(file("check"), `#!/bin/sh\necho BUILD\nexit ${exit}\n`);
    await chmod(file("check"), 0o755);
    await repo.git("add", "-A");
    await repo.git("commit", "-qm", "start");
    await writeFile(file("new.ts"), "export {};\n");
    const { exitCode, stdout } = await run([shell, "-c", line], {
      cwd: repo.path,
      timeoutMs: 10_000,
    });
    const script = await readFile(file("a.py"), "utf8").catch(() => undefined);
    return { exitCode, stdout, script, log: await repo.git("log", "--format=%B") };
  }

  test.each(shells)(
    "under pipefail, in %s, the joined line does what the typed one does after a pass, and fails before git after a failure",
    async (shell) => {
      const lines = [...JOINED, ...RECORDING].map(async ([line, joined]) => {
        const [typed, passed, failed] = await Promise.all([
          runIn(shell, line, 0),
          runIn(shell, `set -o pipefail; ${joined}`, 0),
          runIn(shell, `set -o pipefail; ${joined}`, 3),
        ]);
        expect([line, passed]).toEqual([line, { ...typed, exitCode: 0 }]);
        expect([line, failed.exitCode, failed.log]).toEqual([line, 3, "start\n\n"]);
      });
      await Promise.all(lines);
    }
  );
});

test("a check that ends in braces of its own is read as it is", () => {
  const check = "./gen && { git diff --exit-code; }";
  expect(endsInCheck(`set -o pipefail; ${check}`, check, repo)).toBe(true);
});

test("a `cd` before the check may lead anywhere, such as to a link to the root", () => {
  expect(endsInCheck("cd /link && ./check | tail -5", "./check", repo)).toBe(true);
  expect(endsInCheck("cd /link && cd web && ./check", "cd web && ./check", repo)).toBe(true);
  expect(endsInCheck("cd web && ./check", "cd web && ./check", repo)).toBe(true);
});

test.each([
  "npm start",
  "./check && npm start",
  "./check; npm start",
  "./check && { git add a; npm start; }",
  "npm start & ./check",
  "./check &",
])("a shell that runs %j may go on after the check", (line) => {
  expect(endsInCheck(line, "./check", repo)).toBe(false);
});

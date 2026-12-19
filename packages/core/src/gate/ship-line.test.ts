import { describe, expect, test } from "bun:test";
import { movesHead, shipIn } from "./ship-line";

describe("shipIn", () => {
  test.each([
    "git push",
    "git push -u origin x",
    "git -C repo push",
    'git -c user.name="A B" --no-pager push',
    'git "$FLAGS" push',
    "GIT_TRACE=1 git push",
    "git add . && git commit -m x && git push",
    "(cd repo && git push)",
    "(cd repo && git push) 2>&1 | tail -3",
    "git push>/dev/null",
    "for i in 1 2 3; do git push 2>&1 | tail -2 && break; sleep 2; done",
    "git commit -F - <<'EOF'\nfix: don't drop it\nEOF\ngit push",
    "# Let's ship it\ngit push",
    "gh pr create --fill",
    "glab mr create",
    "env -u A -u B git push -u origin x 2>&1 | tail -5",
    "env A=b git push",
    "timeout -k 5 60 git push",
    "command git -C repo push",
    "env A=b timeout 60 gh pr create --fill",
    "nohup git push &",
    "nice -n 5 git push",
    "exec git push",
    "sudo git push",
    "echo main | xargs git push origin",
    "env A=b git push origin git",
  ])("%j ships", (line) => {
    expect(shipIn(line, "/repo")).toBeDefined();
  });

  test.each([
    "git pushd",
    "echo git push",
    "git stash push",
    "gh pr view",
    'echo "done && git push"',
    "cat > release.md <<'EOF'\ngit push\nEOF",
    "git push origin --delete old-branch",
    "git push --dry-run",
    "env",
    "command -v git",
    "timeout 60 bun test",
    "timeout 60 git push --dry-run",
  ])("%j does not", (line) => {
    expect(shipIn(line, "/repo")).toBeUndefined();
  });

  test.each([
    ["git push", "/repo"],
    ["cd ../other && git push", "/other"],
    ["cd sub; cd deeper; git push", "/repo/sub/deeper"],
    ["git -C ../a -C b push", "/a/b"],
    ["git -C ../other status && git push", "/repo"],
    ["cd sub && env A=b git -C ../other push", "/repo/other"],
    ["(cd ../other && git push)", "/other"],
    ["(cd ../other && bun install) && git push", "/repo"],
    ["(cd ../other); git push", "/repo"],
    ["(cd ../other && at=$(pwd) && git push)", "/other"],
    ["(cd ../other && at=$(git log | head -1) && git push)", "/other"],
    ["(cd ../other && echo 'done :)' && git push)", "/other"],
    ["if (cd ../other && ls); then git push; fi", "/repo"],
  ])("%j runs in %s", (line, dir) => {
    expect(shipIn(line, "/repo")?.dir).toBe(dir);
  });

  test("a push after a cd that only the shell can resolve is not taken to run in the cwd", () => {
    expect(shipIn("cd $(mktemp -d) && git push", "/repo")?.dir).not.toBe("/repo");
  });

  test.each([
    ["git commit -am x && git push", true],
    ["git pull --rebase && git push", true],
    ["(git pull) 2>&1 && git push", true],
    ["git -c user.name=x commit -m y; git push", true],
    ["git switch -c x && gh pr create --fill", true],
    ["git push && git commit -am x && git push", true],
    ["env A=b git commit -m x && git push", true],
    ["git push && git status", false],
    ["git push && git checkout main", false],
    ["git fetch && git add -A && git push", false],
    ["echo git commit && git push", false],
  ])("in %j, a command before the push can move HEAD: %j", (line, movesHead) => {
    expect(shipIn(line, "/repo")?.movesHead).toBe(movesHead);
  });

  test.each([
    ["git push 2>&1 | tail -5", true],
    ["cd ../other && git push -u origin x 2>&1 | tail -5", true],
    ["(cd ../other && git push) 2>&1 | tail -3", true],
    ["git push", false],
    ["git push | head -5", false],
    ["git push; git status | tail -5", false],
    ["git push 2>&1 | tail -5; git status", false],
  ])("in %j, the push is the last command but for a pipe into tail: %j", (line, intoTail) => {
    expect(shipIn(line, "/repo")?.intoTail).toBe(intoTail);
  });

  test("ship.patterns adds commands by their first words", () => {
    const patterns = ["npm publish", " "];
    expect(shipIn("cd pkg && npm publish --access public", "/repo", patterns)?.dir).toBe(
      "/repo/pkg"
    );
    expect(shipIn("git push", "/repo", patterns)).toBeDefined();
    expect(shipIn("env CI=1 npm publish", "/repo", patterns)).toBeDefined();
    for (const line of ["sudo deploy", "sudo git push"]) {
      expect(shipIn(line, "/repo", ["sudo deploy"])).toBeDefined();
    }
    expect(shipIn("npm pack", "/repo", patterns)).toBeUndefined();
    expect(shipIn("npm publish", "/repo")).toBeUndefined();
  });
});

test.each([
  ["git commit -qam x", true],
  ["git -C ../other commit -qam x", true],
  ["bun test 2>&1 | tail -5; git add -A && git commit -m x && git log -1", true],
  ["git push && git checkout main", true],
  ["env A=b git commit -m x", true],
  ["git add -A && git status", false],
  ["echo git commit", false],
  ["git log --grep commit", false],
])("in %j, a command can move HEAD: %j", (line, moves) => {
  expect(movesHead(line)).toBe(moves);
});

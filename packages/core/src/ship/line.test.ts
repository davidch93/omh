import { describe, expect, test } from "bun:test";
import { movesHead, reasonIn, shipIn } from "./line";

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
    "timeout -k 5 60 git push",
    "command git -C repo push",
    "env A=b timeout 60 gh pr create --fill",
    "sudo -u git git push",
    "echo main | xargs -n 1 git push origin",
    "p() { git push -q; }; p",
    "echo git push",
  ])("%j ships", (line) => {
    expect(shipIn(line, "/repo")).toBeDefined();
  });

  test.each([
    "git pushd",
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
    ["uv run git commit --amend -F msg 2>&1 | tail -3; git push", true],
    ['c() { git -c user.name=x commit -q "$@"; }; c -m y && git push', true],
    ["git push && git status", false],
    ["git push && git checkout main", false],
    ["git fetch && git add -A && git push", false],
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

  test.each([
    ["git push", ["HEAD"]],
    ["git push -u origin", ["HEAD"]],
    ["git push origin main", ["main"]],
    ["git push -q -u origin x 2>&1 | tail -3", ["x"]],
    ["(cd sub && git push origin x)2>&1", ["x"]],
    ["env A=b timeout 60 git push origin x", ["x"]],
    ["git push origin main other", ["main", "other"]],
    ["git push --force-with-lease=main origin +main +other:release", ["main", "other"]],
    ["git push -o ci.skip origin HEAD:refs/heads/x", ["HEAD"]],
    ["git push --push-option ci.skip --repo up origin x", ["x"]],
    ["git push origin tag v1", ["v1"]],
    ["git push origin +tag main", ["tag", "main"]],
    ["git push origin 'refs/heads/*:refs/heads/*' ^refs/heads/wip", ["refs/heads/*"]],
    ['git push origin "$BRANCH"', ["$BRANCH"]],
    ['git push origin "$(git branch --show-current)"', ["$(git branch --show-current)"]],
    ["git push origin x $(git branch --show-current)", ["x", "$(…)"]],
    ["git push origin `git branch --show-current`", ["$(…)"]],
    ["git push --force-with-lease=x:$(git rev-parse y) origin x", ["$(…)"]],
    ["git push origin :old", []],
    ["git push --all origin", ["every branch"]],
    ["git push --branches", ["every branch"]],
    ["git push origin :", ["every branch"]],
    ["git push origin +:", ["every branch"]],
    ["git push origin main --tags", ["main", "every tag"]],
    ["git push origin main --tag", ["main", "every tag"]],
    ["git push --branch -- origin", ["every branch"]],
    ["git push --mirr", ["every branch and tag"]],
    ["git push -- origin x", ["x"]],
    ["git push --mirror origin", ["every branch and tag"]],
    ["gh pr create --head other --fill", ["HEAD"]],
    ["git push -u origin other; gh pr create --head other", ["other", "HEAD"]],
    ["git push origin main && git push origin other", ["main", "other"]],
  ])("%j sends %j", (line, sent) => {
    const sends = shipIn(line, "/repo")?.sends ?? [];
    expect(sends.map((one) => (one.kind === "ref" ? one.ref : `every ${one.of}`))).toEqual(sent);
  });

  test("each name is read where its own push runs", () => {
    expect(shipIn("git -C ../other push && git push origin x", "/repo")?.sends).toEqual([
      { kind: "ref", ref: "HEAD", dir: "/other" },
      { kind: "ref", ref: "x", dir: "/repo" },
    ]);
  });

  test("ship.patterns adds commands, and one of a single word only as a command's first", () => {
    const patterns = ["npm publish", " "];
    expect(shipIn("cd pkg && npm publish --access public", "/repo", patterns)?.dir).toBe(
      "/repo/pkg"
    );
    expect(shipIn("git push", "/repo", patterns)).toBeDefined();
    expect(shipIn("env CI=1 npm publish", "/repo", patterns)).toBeDefined();
    expect(shipIn("CI=1 ./deploy.sh prod", "/repo", ["./deploy.sh"])).toBeDefined();
    expect(shipIn("cat ./deploy.sh", "/repo", ["./deploy.sh"])).toBeUndefined();
    expect(shipIn("npm pack", "/repo", patterns)).toBeUndefined();
    expect(shipIn("npm publish", "/repo")).toBeUndefined();
  });
});

test.each([
  ["git commit -qam x", true],
  ["git -C ../other commit -qam x", true],
  ["bun test 2>&1 | tail -5; git add -A && git commit -m x && git log -1", true],
  ["git push && git checkout main", true],
  ["uv run git commit -m x", true],
  ["git add -A && git status", false],
  ["git log --grep commit", false],
])("in %j, a command can move HEAD: %j", (line, moves) => {
  expect(movesHead(line)).toBe(moves);
});

describe("reasonIn", () => {
  const push = "git push origin x";

  test.each([
    [`${push}  # leaves a.ts:4: on purpose`, "a.ts:4: on purpose"],
    [`${push} # Leaves: a.ts:4: on purpose`, "a.ts:4: on purpose"],
    [`${push} 2>&1 | tail -20  # leaves a.ts:4: on purpose`, "a.ts:4: on purpose"],
    [`# leaves a.ts:4: on purpose\n${push}`, "a.ts:4: on purpose"],
    [`${push} \\\n  # leaves a.ts:4: on purpose`, "a.ts:4: on purpose"],
    [`${push}  # leaves a.ts:4: old\n# leaves b.ts:7: not ours`, "a.ts:4: old; b.ts:7: not ours"],
    [
      `gh pr create --body "$(cat <<'EOF'\n# leaves it\nEOF\n)"  # leaves a.ts:4: old`,
      "a.ts:4: old",
    ],
    [
      `${push}  # leaves a.ts:4: the user's "cap" (see $(date)) \`x\``,
      'a.ts:4: the user\'s "cap" (see $(date)) `x`',
    ],
    [
      `${push}  # leaves a.ts:4: use git push --all; git commit && git push origin y`,
      "a.ts:4: use git push --all; git commit && git push origin y",
    ],
  ])("reads %j, and the push is the same as without it", (line, reason) => {
    expect(reasonIn(line)).toBe(reason);
    const { intoTail: _, ...ship } = shipIn(line, "/repo") ?? {};
    const { intoTail: __, ...bare } =
      shipIn(line.startsWith("gh") ? "gh pr create" : push, "/repo") ?? {};
    expect(ship).toEqual(bare);
  });

  test.each([
    push,
    `${push}  # leaves`,
    `${push}  # nothing leaves here`,
    `${push} # leavesit`,
    `${push} x#leaves a.ts:4: old`,
    `gh pr create --body "# leaves a.ts:4: old"`,
    `gh pr create --body-file - <<'EOF'\n# leaves a.ts:4: old\nEOF`,
  ])("finds none in %j", (line) => {
    expect(reasonIn(line)).toBeUndefined();
  });
});

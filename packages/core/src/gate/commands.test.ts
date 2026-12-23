import { expect, test } from "bun:test";
import {
  endsInTail,
  hidesCommands,
  readsWhole,
  splitCommands,
  withoutComment,
  wordsOf,
} from "./commands";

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

test.each([
  ["make check # it's fine && rm x", "make check"],
  ["a && b;# both", "a && b;"],
  [`grep "a # b" 'c # d' # e`, `grep "a # b" 'c # d'`],
  ["# all of it", ""],
  ["echo \\# $# a#b", "echo \\# $# a#b"],
  ["make check \\", "make check \\"],
  ['test -z "$(gofmt -l .)" # format', 'test -z "$(gofmt -l .)"'],
  ["find . -exec sh -n {} \\; # syntax", "find . -exec sh -n {} \\;"],
])("%j without its comment", (line, command) => {
  expect(withoutComment(line)).toBe(command);
});

test.each([
  "pytest -k a\\ #1",
  "echo \\;#x",
  'test -z "$(grep "TODO #" a.ts)"',
  `echo "\${x:-"a #b"}"`,
  "echo `date #b` c",
])("%j stays whole: its # is text, or may be", (line) => {
  expect(withoutComment(line)).toBe(line);
});

test("a backslash at a line's end joins it to the next", () => {
  expect(splitCommands("cd x && \\\n  git push \\\n  -u")).toEqual(["cd x", "git push    -u"]);
});

test.each([
  ["git  push -u origin x", ["git", "push", "-u", "origin", "x"]],
  ["(cd x", ["cd", "x"]],
  ["git push) 2>&1", ["git", "push"]],
  ["git push)2>&1", ["git", "push"]],
  ["git push>push.log", ["git", "push"]],
  ["git push origin v2>push.log", ["git", "push", "origin", "v2"]],
  ["git push origin x&>>push.log", ["git", "push", "origin", "x"]],
  ["git 2> 'my log' push >/dev/null x", ["git", "push", "x"]],
  ["git push x > /tmp/$(date +%s).log 2>&1", ["git", "push", "x"]],
  ["git commit -F - <<'EOF'", ["git", "commit", "-F", "-"]],
  ["echo '2>&1' \"a > b\" 60 c\\>d", ["echo", "2>&1", "a > b", "60", "c>d"]],
  [
    "git push origin $(git branch --show-current)",
    ["git", "push", "origin", "$(git", "branch", "--show-current"],
  ],
  ["{ git push", ["git", "push"]],
  ["do git push", ["git", "push"]],
  ["if ! git push", ["git", "push"]],
  ["done", ["done"]],
  ["A=1 B='x y' git push", ["git", "push"]],
  ["A+=1 git push", ["git", "push"]],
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
  ["git push | tail -5 2>&1", true],
  ["git push | tail -5 > push.log", true],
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

test.each([
  ["cat <<EOF > a\nit's (x\nEOF\nls", true],
  ["cat <<-'EOF' | sh\n\tx\n\tEOF\nls", true],
  ["cat <<\\EOF\nx\nEOF\nls", true],
  ["cat <<A <<B\na\nA\nb\nB\nls", true],
  ["cat > a.cc <<EOF\ncout << x;\nEOF\nls", true],
  ["cat <<< hi; ls", true],
  ["cat <<EOF\nx\n  EOF\nls", false],
  ["cat <<EOF\nx\nEOF \nls", false],
  ["cat <<-EOF\nx\n  EOF\nls", false],
  ["cat <<EOF\nx", false],
  ["cat <<EOF\nx \\\nEOF\nls", false],
  ["cat <<EOF && \\\nls\nx\nEOF", false],
  ["echo $(date) `date` '(' \"`\"; ls", true],
  ["echo $(date; ls)", false],
  ["echo `date; ls`", false],
  ["(cd x && ls); ls", false],
])("%j is read as the shell reads it: %j", (script, whole) => {
  expect(readsWhole(script)).toBe(whole);
});

test.each([
  ["npm test && npm run lint", false],
  ['pytest -m "not (slow or gpu)"', false],
  ["echo '$(rm a) `rm a`'", false],
  ["echo \\(a\\)", false],
  ["npm test 2>&1 | tail -5", false],
  ["npm test -- $(git diff --name-only)", true],
  ['npm test "$(git diff --name-only)"', true],
  ["echo `date`", true],
  ['echo "`date`"', true],
  ["(cd web && npm test)", true],
  ["diff <(npm test) want.txt", true],
  ["sh <<EOF\nnpm test\nEOF", true],
])("%j can run a command that splitting does not show: %j", (line, hides) => {
  expect(hidesCommands(line)).toBe(hides);
});

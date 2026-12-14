import { expect, test } from "bun:test";
import { splitCommands } from "./commands";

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

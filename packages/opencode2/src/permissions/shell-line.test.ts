import { expect, test } from "bun:test";
import { commandsOf, namesIn, type Word } from "./shell-line";

const read = (line: string) => commandsOf(line)?.map((command) => command.read);
const typed = (line: string) => commandsOf(line)?.map((command) => command.typed);

test.each<[string, string[]]>([
  ["git log --oneline", ["git log --oneline"]],
  [
    "rg x | head -5 && ls; cat a || ls\nwc -l b |& tail",
    "rg x,head -5,ls,cat a,ls,wc -l b,tail".split(","),
  ],
  ["rg x \\\n  src", ["rg x src"]],
  ["rg fo\\\no", ["rg foo"]],
  ["", []],
])("%j is plain commands", (line, commands) => {
  expect(read(line)).toEqual(commands);
});

test.each<[string, string[]]>([
  [`rg 'a; b $c' && ls`, ["rg a; b $c", "ls"]],
  [`rg "a | b" "it's"`, ["rg a | b it's"]],
  [`rg "foo$" "(a$|b)" "\\$x"`, ["rg foo$ (a$|b) $x"]],
  [`rg "\\.\\." "\\"a\\\\"`, ['rg \\.\\. "a\\']],
  ["find . -ex''ec ls \\;", ["find . -exec ls ;"]],
  [`git show "HEAD@{1}"`, ["git show HEAD@{1}"]],
  ["ls \\$'a\\'; export X=1 #'", ["ls $a\\", "export X=1"]],
])("%j: quotes hold what is in them, and are removed", (line, commands) => {
  expect(read(line)).toEqual(commands);
});

test.each<[string, string[]]>([
  ["git log # it's fine", ["git log"]],
  ["# it's\nls;#it's\ncat a", ["ls", "cat a"]],
  ["rg issue#3", ["rg issue#3"]],
])("%j: a comment is no command", (line, commands) => {
  expect(read(line)).toEqual(commands);
});

test.each<[string, string[]]>([
  [`pytest  -m "not (a or b)" && ls 'a b' # it's`, [`pytest  -m "not (a or b)"`, "ls 'a b'"]],
  ["ls \\$'a\\' && ls 'b'", ["ls \\$'a\\'", "ls 'b'"]],
])("%j: each command is also there as typed", (line, commands) => {
  expect(typed(line)).toEqual(commands);
});

test.each<[string, Partial<Word>[]]>([
  [`cat "my dir/f" a' 'b ""`, [{ text: "my dir/f" }, { text: "a b" }, { text: "" }]],
  [`ls a/*.ts 'a'/?.ts "*" \\*`, [{ glob: 2 }, { glob: 2 }, { glob: -1 }, { glob: -1 }]],
  [`ls "[a]"b[cd]`, [{ text: "[a]b[cd]", glob: 4 }]],
  ["ls ~ ~/a =ls", Array(3).fill({ expands: true })],
  [`ls "~/b" \\~ "=ls" a~=`, Array(4).fill({ expands: false })],
])(
  "%j: each word is there as the shell reads it, with what the shell will expand",
  (line, words) => {
    expect(commandsOf(line)?.[0]?.words.slice(1)).toMatchObject(words);
  }
);

test.each<[string, string[]]>([
  ["git log | sort -u && cat a", ["git", "sort", "cat"]],
  ["TOKEN=secret; TOKEN=secret curl x", ["TOKEN=", "TOKEN="]],
  ["  cat $(echo secret) && ls", ["cat"]],
  ["TOKEN=secret curl $X", ["TOKEN="]],
  ["cat>/secret/file", ["cat"]],
  ['"$SECRET" a', []],
])("%j: the names for a log hold no argument", (line, names) => {
  expect(namesIn(line)).toEqual(names);
});

test.each<[string, string[]]>([
  ["export X=1; ls", ["export X=1", "ls"]],
  ["X=a/b && ls", ["X=a/b", "ls"]],
  ["for PATH in a; do ls; done", ["for PATH in a", "do ls", "done"]],
  ["[[ -f a ]] && ls", ["[[ -f a ]]", "ls"]],
  ["ls \\\\\nexport X=1", ["ls \\", "export X=1"]],
])("%j: what the shell does besides its commands shows", (line, commands) => {
  expect(read(line)).toEqual(commands);
});

test.each([
  "cat $(export X=1; ls)",
  `cat "$(ls)"`,
  "cat `ls`",
  `cat "\`ls\`"`,
  "gh issue view 1 -R $X",
  `rg "$X"`,
  `ls "\${X:=a}"`,
  "ls $'\\x2d'",
  "ls > a",
  "ls 2>/dev/null",
  "cat < a",
  "cat <<E\nls\nE",
  "(ls)",
  "((PATH=1))",
  "ls *(e:ls:)",
  "{ ls; }",
  "find . {-exe,x}c",
  "ls & cat a",
  `rg "a`,
  "rg 'a",
  "ls \\",
  // The shell reads no comment here, or one that a quote in it would hide the next line behind.
  "ls \\ #; export X=1",
  "ls \\\n# it's\nexport X=1 #'",
  `cat "a"#b`,
])("%j can't be read as plain commands", (line) => {
  expect(commandsOf(line)).toBeUndefined();
});

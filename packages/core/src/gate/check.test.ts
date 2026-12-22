import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configOf, shExec, tempDir } from "../testing";
import { resolveCheck } from "./check";

const fence = "```";
const noCheck = configOf();

async function checkOf(agents: string): Promise<string | undefined> {
  return await checkIn({ "AGENTS.md": agents });
}

/** The check a project with these instruction files gives. */
async function checkIn(files: Record<string, string>): Promise<string | undefined> {
  await using dir = await tempDir();
  for (const [name, text] of Object.entries(files)) await writeFile(join(dir.path, name), text);
  // Awaited here: returned as a promise, the read would race the directory's removal.
  return await resolveCheck(dir.path, noCheck);
}

test("the check option wins over AGENTS.md", async () => {
  await using dir = await tempDir();
  await writeFile(
    join(dir.path, "AGENTS.md"),
    `## Checks\n\n${fence}sh\nbun run check\n${fence}\n`
  );
  expect(await resolveCheck(dir.path, configOf({ check: "make check" }))).toBe("make check");
});

test("with no AGENTS.md, or no heading for it, no check resolves and the work is unverified", async () => {
  await using dir = await tempDir();
  expect(await resolveCheck(dir.path, noCheck)).toBeUndefined();
  expect(await checkOf("# Project\n\nRun `make build` first.\n")).toBeUndefined();
});

test("CLAUDE.md gives the check when AGENTS.md is missing or names none, as OpenCode reads both", async () => {
  const claude = `## Checks\n\n${fence}sh\nmake check\n${fence}\n`;
  expect(await checkIn({ "CLAUDE.md": claude })).toBe("make check");
  expect(
    await checkIn({ "AGENTS.md": "# Project\n\nRun `make build`.\n", "CLAUDE.md": claude })
  ).toBe("make check");
  expect(
    await checkIn({ "AGENTS.md": "## Checks\n\n`bun run check`\n", "CLAUDE.md": claude })
  ).toBe("bun run check");
});

test.each([
  ["a fenced block", `## Checks\n\n${fence}sh\nbun run check\n${fence}\n`, "bun run check"],
  ["inline code", "## Testing\n\nRun `npm test` before you push.\n", "npm test"],
  [
    "a heading nested under another",
    `# Dev\n\n## Setup\n\n${fence}\nbun install\n${fence}\n\n### Validation\n\n${fence}\nmake check\n${fence}\n`,
    "make check",
  ],
  ["a heading in any case, closed by hashes", "### CHECK ###\n\n`just check`\n", "just check"],
  [
    "the fenced block, before inline code earlier in the section",
    `## Checks\n\nCI runs \`tsc --noEmit\` too.\n\n${fence}sh\nbun run check\n${fence}\n`,
    "bun run check",
  ],
  [
    "a subsection's block, which belongs to its section",
    `## Checks\n\n### All of them\n\n${fence}\nmake check\n${fence}\n`,
    "make check",
  ],
  [
    "the block's one command: blank lines, comments and a prompt skipped",
    `## Checks\n\n${fence}sh\n\n# everything CI runs\n$ uvx prek run --all-files\n\n# and no more\n${fence}\n`,
    "uvx prek run --all-files",
  ],
  [
    "a block, past one that is only a comment",
    `## Checks\n\n${fence}sh\n# see below\n${fence}\n\n${fence}sh\nmake check\n${fence}\n`,
    "make check",
  ],
  [
    "two blocks and a sentence that all give the same command",
    `## Checks\n\n${fence}sh\nmake check\n${fence}\n\nIn a container:\n\n${fence}sh\nmake check\n${fence}\n`,
    "make check",
  ],
  [
    "inline code that names one command twice",
    "## Testing\n\nRun `npm test`. CI runs `npm test` too.\n",
    "npm test",
  ],
  [
    "a command a trailing backslash continues",
    `## Checks\n\n${fence}bash\nuv run ruff check . && \\\n  uv run pytest\n${fence}\n`,
    "uv run ruff check . && uv run pytest",
  ],
  [
    "a command, without the redirection a trailing backslash continues it onto",
    `## Checks\n\n${fence}sh\nnpm test \\\n  > /dev/null\n${fence}\n`,
    "npm test",
  ],
  [
    "a command, without the comment after it",
    `## Checks\n\n${fence}sh\nbun run check   # what CI runs\n${fence}\n`,
    "bun run check",
  ],
  [
    "a continued command, without the comment after its last line",
    `## Checks\n\n${fence}sh\nuv run ruff check . && \\\n  uv run pytest  # both\n${fence}\n`,
    "uv run ruff check . && uv run pytest",
  ],
  [
    "a command whose comment ends in a backslash, which continues nothing",
    `## Checks\n\n${fence}sh\nmake check # all of it \\\n\n${fence}\n`,
    "make check",
  ],
  [
    "a command with a # in quotes, which starts no comment",
    `## Checks\n\n${fence}sh\ngrep -q '# ok' a.ts\n${fence}\n`,
    "grep -q '# ok' a.ts",
  ],
  [
    "a command with a # inside a word, which starts no comment",
    `## Checks\n\n${fence}sh\nmake build#1\n${fence}\n`,
    "make build#1",
  ],
  [
    "a shell block, past an example in another language",
    `## Testing\n\n${fence}ts\nimport { test } from "bun:test";\n${fence}\n\n${fence}console\n$ make check\n${fence}\n`,
    "make check",
  ],
  [
    "inline code, when the section's only block is an example",
    `## Testing\n\n${fence}json\n{ "a": 1 }\n${fence}\n\nRun \`bun test\`.\n`,
    "bun test",
  ],
  ["inline code, without its comment", "## Testing\n\n`npm test # all of it`\n", "npm test"],
  [
    "inline code, past a Rust attribute, which the shell would pass as a comment",
    "## Testing\n\nTests live in `#[cfg(test)] mod tests`. Run `cargo test`.\n",
    "cargo test",
  ],
  [
    "inline code in doubled backticks, not the prose between two of them",
    "## Testing\n\nAdd no ``# type: ignore`` to a test. Run ``pytest -q``.\n",
    "pytest -q",
  ],
  [
    "inline code with a path as its command",
    "## Testing\n\nRun `./gradlew -p core test`.\n",
    "./gradlew -p core test",
  ],
  ["inline code after a variable", "## Testing\n\nRun `CI=1 npm test`.\n", "CI=1 npm test"],
  [
    "inline code after two variables",
    "## Testing\n\nRun `A=1 B=2 npm test`.\n",
    "A=1 B=2 npm test",
  ],
  [
    "a Checks section, before a Testing section that comes first",
    `## Testing\n\n${fence}sh\nnpm install\nnpm test\n${fence}\n\n## Checks\n\n${fence}sh\nnpm test\n${fence}\n`,
    "npm test",
  ],
  [
    "a Check section, before a Testing section that comes first",
    `## Testing\n\n${fence}sh\nnpm install\n${fence}\n\n## Check\n\n${fence}sh\nnpm test\n${fence}\n`,
    "npm test",
  ],
  [
    "the section after an empty Checks section",
    `## Testing\n\n${fence}sh\nnpm test\n${fence}\n\n## Checks\n\n`,
    "npm test",
  ],
  ["a lone command in a shell block", `## Testing\n\n${fence}sh\nmake\n${fence}\n`, "make"],
  ["a tilde fence", "## Checks\n\n~~~\nmake check\n~~~\n", "make check"],
  ["a fence left open", `## Checks\n\n${fence}\nmake check\n`, "make check"],
  [
    "the next section named for it, when the first has no command",
    "## Testing\n\nUnit tests live in `tests/`.\n\n## Validation\n\n`make check`\n",
    "make check",
  ],
])("AGENTS.md gives the check in %s", async (_, agents, check) => {
  expect(await checkOf(agents)).toBe(check);
});

test.each([
  [
    "after the section ends at a heading of its level",
    "## Checks\n\nThere are none.\n\n## Build\n\n`make build`\n",
  ],
  [
    "inside a fence, where a heading is no heading",
    `${fence}\n## Checks\n\`make check\`\n${fence}\n`,
  ],
  ["that is only a comment", "## Testing\n\nTests live in `#[cfg(test)] mod tests`.\n"],
  [
    "that is prose naming a path, with a command after it",
    "## Testing\n\nUnit tests live in `tests/`. Run `make test` for all of them.\n",
  ],
  ["that is PHP", "## Testing\n\nUse `$this->faker->word()` in a test.\n"],
  ["that is a glob", "## Testing\n\nFiles match `*.test.ts`.\n"],
  ["that is only a variable", "## Testing\n\nSet `TZ=Europe/Paris`.\n"],
  ["that is two words, the first no plain name", "## Testing\n\nUse `$this->assertSame(1, 2)`.\n"],
  ["that is one word", "## Testing\n\nRun `pytest`.\n"],
  ["under a heading with another name", "## Checks and tests\n\n`make check`\n"],
  [
    "in a block in another language",
    `## Testing\n\n${fence}python\ndef test_a(): pass\n${fence}\n`,
  ],
])("AGENTS.md gives no check from code %s", async (_, agents) => {
  expect(await checkOf(agents)).toBeUndefined();
});

describe("a section of several commands (#115)", () => {
  const block = (...lines: string[]) => `${fence}sh\n${lines.join("\n")}\n${fence}\n`;

  test.each([
    ["a list to run", ["cargo fmt --check", "cargo clippy", "cargo test"]],
    ["a setup, then the check", ["npm ci", "npm test"]],
    ["a cd, then the check", ["cd web", "npm test"]],
    ["a variable, then the check", ["export CI=1", "npm test"]],
    ["a choice", ["npm test", "npm test -- one.test.ts  # one file", "npm run test:watch"]],
    ["two, with a comment on the first that ends in a backslash", ["make # all \\", "make clean"]],
    ["two, the second behind a prompt", ["$ npm run lint", "$ npm test"]],
    ["a command, then its output", ["$ npm test", "12 passed"]],
    ["two, the first ending in an escaped backslash", ["echo a\\\\", "npm test"]],
    ["two, with quotes that hide the line break", [`a "$(printf '"')"`, "npm test -- 'b'"]],
    ["one that quotes a line break", ["python -c '", "import app'"]],
  ])("whose block is %s gives no check", async (_, lines) => {
    expect(await checkOf(`## Checks\n\n${block(...lines)}`)).toBeUndefined();
    expect(await checkOf(`## Testing\n\n${block(...lines)}`)).toBeUndefined();
  });

  test.each([
    ["a block each", `${block("npm run lint")}\nThen:\n\n${block("npm test")}`],
    ["a subsection each", `### Lint\n\n${block("npm run lint")}\n### Unit\n\n${block("npm test")}`],
    [
      "the check's block, and one to fix",
      `${block("make check")}\nTo fix:\n\n${block("make fix")}`,
    ],
    ["inline code in a list", "- Lint: `npm run lint`\n- Tests: `npm test`\n"],
    ["inline code in a sentence", "Run `cargo build --all`, then `cargo test --all`.\n"],
  ])("with %s gives no check", async (_, section) => {
    expect(await checkOf(`## Checks\n\n${section}`)).toBeUndefined();
    expect(await checkOf(`## Testing\n\n${section}`)).toBeUndefined();
  });

  test.each([
    ["inline code in the section", { "AGENTS.md": "Install it with `pre-commit install`.\n" }],
    ["a later block", { "AGENTS.md": `\n${block("npm run build")}` }],
    ["a Testing section", { "AGENTS.md": `\n## Testing\n\n${block("npm test")}` }],
    ["CLAUDE.md", { "CLAUDE.md": `## Checks\n\n${block("npm test")}` }],
  ])("ends the search, so %s gives none either", async (_, files) => {
    const { "AGENTS.md": rest = "", ...others } = files as Record<string, string>;
    const agents = `## Checks\n\n${block("npm run lint", "npm test")}\n${rest}`;
    expect(await checkIn({ "AGENTS.md": agents, ...others })).toBeUndefined();
  });

  test.each([
    ["ends in &&", ["npm run lint &&", "  npm test"]],
    ["ends in && and a comment", ["npm run lint && # style", "# then", "npm test  # all"]],
    ["ends in && and a backslash", ["npm run lint && \\", "  npm test"]],
    ["ends in a backslash, before &&", ["npm run lint \\", "  && npm test"]],
    ["ends in &&, and the last is behind the shell's prompt", ["$ npm run lint &&", "> npm test"]],
    ["ends in && and a backslash, before that prompt", ["$ npm run lint && \\", "> npm test"]],
  ])("is one check when each line but the last %s", async (_, lines) => {
    expect(await checkOf(`## Checks\n\n${block(...lines)}`)).toBe("npm run lint && npm test");
  });
});

/** The check that `line` resolves to from AGENTS.md's Checks block, and as the `check` option. */
async function bothWays(line: string): Promise<(string | undefined)[]> {
  await using dir = await tempDir();
  await writeFile(join(dir.path, "AGENTS.md"), `## Checks\n\n${fence}sh\n${line}\n${fence}\n`);
  const fromFile = await resolveCheck(dir.path, noCheck);
  return [fromFile, await resolveCheck(dir.path, configOf({ check: line }))];
}

test.each([
  ["a pipe into tail, after 2>&1", "npm test 2>&1 | tail -50", "npm test"],
  ["a pipe into tail with no count", "npm test | tail", "npm test"],
  ["a pipe into tail with -n", "npm test 2>&1 | tail -n 40", "npm test"],
  ["2>&1", "npm test 2>&1", "npm test"],
  [">/dev/null and 2>&1", "npm test >/dev/null 2>&1", "npm test"],
  ["> /dev/null", "npm test > /dev/null", "npm test"],
  ["a pipe into tail after &&", "cd web && npm test 2>&1 | tail -5", "cd web && npm test"],
])("the check drops %s, from AGENTS.md and from the option", async (_, line, check) => {
  expect(await bothWays(line)).toEqual([check, check]);
});

test.each([
  ["joins commands with ;", "npm test; echo done"],
  ["joins commands with ||", "npm test || true"],
  ["pipes into head", "npm test | head -20"],
  ["pipes into tee", "npm test 2>&1 | tee test.log"],
  ["pipes into grep after tail", "npm test | tail -50 | grep fail"],
  ["pipes into tail with -f, which is not the form OMH drops", "npm test | tail -f"],
  ["pipes stderr too with |&", "npm test |& tail -5"],
  ["ends in &", "npm test &"],
  ["redirects with &>, which dash runs as &", "npm test &>/dev/null"],
  ["sets pipefail before its pipe with ;", "set -o pipefail; npm test | tail -5"],
  ["joins commands with ; in a subshell", "(npm test; true)"],
  ["joins commands with ; after a # that ends a quoted word", 'npm test "x"#; true'],
  ["is a pipe into tail and nothing else", "| tail -5"],
  ["only sets a variable", "CI=1"],
  ["only redirects", ">/dev/null"],
])("a check that %s is no check, from AGENTS.md and from the option", async (_, line) => {
  expect(await bothWays(line)).toEqual([undefined, undefined]);
});

test.each([
  ["of two lines", "npm test\necho done"],
  ["that is only a comment", "# npm test"],
])("a check option %s is no check", async (_, check) => {
  await using dir = await tempDir();
  expect(await resolveCheck(dir.path, configOf({ check }))).toBeUndefined();
});

test.each([
  ["commands joined with &&", "npm run lint && npm test"],
  ["a pipe inside $(…)", "npm test -- $(git diff --name-only | grep ts)"],
  ["a pipe inside backticks", "npm test -- `git ls-files | grep ts`"],
  ["a pipe and a ; inside quotes", "grep -c 'a|b;c' log.txt"],
  ["2>/dev/null, which a run of the check keeps too", "npm test 2>/dev/null"],
])("a check with %s runs as written, from AGENTS.md and from the option", async (_, line) => {
  expect(await bothWays(line)).toEqual([line, line]);
});

// Invariant 4 for OMH's own run, in the real `sh`, which is dash in CI on Linux.
test.each([
  "false 2>&1 | tail -50",
  "false | tail",
  "false >/dev/null 2>&1",
  "true && false 2>&1 | tail -5",
  "false 2>/dev/null",
  "false -- $(echo a | grep b)",
  "false 'a|b;c'",
])("each check OMH runs, such as %s, fails in sh when its command fails", async (line) => {
  await using dir = await tempDir();
  const check = await resolveCheck(dir.path, configOf({ check: line }));
  if (check === undefined) throw new Error(`no check from ${line}`);
  expect((await shExec(check, { cwd: dir.path, timeoutMs: 10_000 })).exitCode).not.toBe(0);
});

test("this repo's own AGENTS.md gives its check", async () => {
  const root = join(import.meta.dir, "..", "..", "..", "..");
  expect(await resolveCheck(root, noCheck)).toBe("bun run check");
});

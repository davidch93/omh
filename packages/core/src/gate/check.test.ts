import { expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configOf, tempDir } from "../testing";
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
  expect(await checkOf("# Project\n\nRun `make` to build.\n")).toBeUndefined();
  expect(await checkOf("## Checks\n\nNothing to run yet.\n\n## Build\n\n`make`\n")).toBeUndefined();
});

test("CLAUDE.md gives the check when AGENTS.md is missing or names none, as OpenCode reads both", async () => {
  const claude = `## Checks\n\n${fence}sh\nmake check\n${fence}\n`;
  expect(await checkIn({ "CLAUDE.md": claude })).toBe("make check");
  expect(await checkIn({ "AGENTS.md": "# Project\n\nRun `make`.\n", "CLAUDE.md": claude })).toBe(
    "make check"
  );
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
    `## Checks\n\nCI runs \`tsc\` too.\n\n${fence}sh\nbun run check\n${fence}\n`,
    "bun run check",
  ],
  [
    "a subsection's block, which belongs to its section",
    `## Checks\n\n### All of them\n\n${fence}\nmake check\n${fence}\n`,
    "make check",
  ],
  [
    "the block's first command: blank lines, comments and a prompt skipped",
    `## Checks\n\n${fence}sh\n\n# everything CI runs\n$ uvx prek run --all-files\nuvx prek\n${fence}\n`,
    "uvx prek run --all-files",
  ],
  [
    "a command a trailing backslash continues",
    `## Checks\n\n${fence}bash\nuv run ruff check . && \\\n  uv run pytest\n${fence}\n`,
    "uv run ruff check . && uv run pytest",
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
    `## Checks\n\n${fence}sh\nmake check # all of it \\\nmake clean\n${fence}\n`,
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
  [
    "a Check section, before a Testing section that comes first",
    `## Testing\n\n${fence}sh\nnpm install\n${fence}\n\n## Check\n\n${fence}sh\nnpm test\n${fence}\n`,
    "npm test",
  ],
  [
    "inline code after two variables",
    "## Testing\n\nRun `A=1 B=2 npm test`.\n",
    "A=1 B=2 npm test",
  ],
  ["inline code after a variable", "## Testing\n\nRun `CI=1 npm test`.\n", "CI=1 npm test"],
  [
    "a Checks section, before a Testing section that comes first",
    `## Testing\n\n${fence}sh\nnpm install\nnpm test\n${fence}\n\n## Checks\n\n${fence}sh\nnpm test\n${fence}\n`,
    "npm test",
  ],
  [
    "the section after an empty Checks section",
    `## Testing\n\n${fence}sh\nnpm install\nnpm test\n${fence}\n\n## Checks\n\n`,
    "npm install",
  ],
  ["a lone command in a shell block", `## Testing\n\n${fence}sh\nmake\n${fence}\n`, "make"],
  ["a tilde fence", "## Checks\n\n~~~\nmake check\n~~~\n", "make check"],
  ["a fence left open", `## Checks\n\n${fence}\nmake check\n`, "make check"],
  [
    "the next section named for it, when the first has no command",
    "## Testing\n\nSee below.\n\n## Checks\n\n`make check`\n",
    "make check",
  ],
])("AGENTS.md gives the check in %s", async (_, agents, check) => {
  expect(await checkOf(agents)).toBe(check);
});

test.each([
  [
    "after the section ends at a heading of its level",
    "## Checks\n\nThere are none.\n\n## Build\n\n`make`\n",
  ],
  ["inside a fence, where a heading is no heading", `${fence}\n## Checks\n\`make\`\n${fence}\n`],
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

test("this repo's own AGENTS.md gives its check", async () => {
  const root = join(import.meta.dir, "..", "..", "..", "..");
  expect(await resolveCheck(root, noCheck)).toBe("bun run check");
});

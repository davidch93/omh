import { expect, test } from "bun:test";
import { CAST, COMMAND_PROMPTS, nameOf, PROMPTS, type Role } from "./index";

test.each(Object.entries(PROMPTS))(
  "the %s prompt is the text of its Markdown file",
  async (name, text) => {
    const file = Bun.file(new URL(`../prompts/${name}.md`, import.meta.url));

    expect(text).not.toBe("");
    expect(text).toBe(await file.text());
  }
);

test("the Conductor's prompt stays within 60 lines, and says MUST, NEVER, ALWAYS or do not at most twice", () => {
  const lines = PROMPTS.conductor.trimEnd().split("\n");
  const absolutes = [
    ...PROMPTS.conductor.matchAll(/\b(?:MUST|NEVER|ALWAYS)\b/g),
    ...PROMPTS.conductor.matchAll(/\bdo\s+not\b/gi),
  ];

  expect(lines.length).toBeLessThanOrEqual(60);
  expect(absolutes.length).toBeLessThanOrEqual(2);
});

test("the Critic's prompt stays under 80 lines", () => {
  expect(PROMPTS.critic.trimEnd().split("\n").length).toBeLessThan(80);
});

test("each file in prompts/commands is the prompt of the command it is named for", async () => {
  const dir = new URL("../prompts/commands/", import.meta.url).pathname;
  const files = await Array.fromAsync(new Bun.Glob("*.md").scan(dir), async (file) => [
    file.replace(/\.md$/, ""),
    await Bun.file(`${dir}${file}`).text(),
  ]);

  expect(files.length).toBeGreaterThan(0);
  expect(Object.fromEntries(files)).toEqual(COMMAND_PROMPTS);
});

test.each(Object.entries(COMMAND_PROMPTS))(
  "the prompt of /%s stays within 20 lines and 300 words, with no all-caps rule word and no shell block",
  (_, text) => {
    expect(text.trimEnd().split("\n").length).toBeLessThanOrEqual(20);
    expect(text.trim().split(/\s+/).length).toBeLessThanOrEqual(300);
    expect(text).not.toMatch(/\b(?:MUST|NEVER|ALWAYS)\b/);
    // The host would run the command in one of a command file's, with no permission asked.
    expect(text).not.toContain("!`");
  }
);

test.each(Object.entries(CAST))(
  "the %s is named `<Character> — <Role>` with a hex colour",
  (role, persona) => {
    const roleWord = role.charAt(0).toUpperCase() + role.slice(1);

    expect(persona.name).toMatch(new RegExp(`^\\S.* — ${roleWord}$`));
    expect(persona.color).toMatch(/^#[0-9A-F]{6}$/i);
  }
);

test("a sentence names an agent by character and role for the user, and by role alone for a model", () => {
  const roles = Object.keys(CAST) as Role[];

  expect(roles.map((role) => [nameOf(role, "user"), nameOf(role, "model")])).toMatchInlineSnapshot(`
    [
      [
        "Headmaster Dumbledore (Conductor)",
        "the Conductor",
      ],
      [
        "Professor Snape (Critic)",
        "the Critic",
      ],
      [
        "Hermione Granger (Scout)",
        "the Scout",
      ],
    ]
  `);
});

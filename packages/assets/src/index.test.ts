import { expect, test } from "bun:test";
import { CAST, nameOf, PROMPTS, type Role } from "./index";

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

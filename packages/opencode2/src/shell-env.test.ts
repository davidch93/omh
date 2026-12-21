import { expect, test } from "bun:test";
import { shellEnv } from "./shell-env";

test("before 2.6.4 a command gets the terminal's type and the marks of OpenCode's shell", () => {
  expect(shellEnv("2.6.3")).toEqual({
    AGENT: "1",
    OPENCODE: "1",
    OPENCODE_TERMINAL: "1",
    TERM: "xterm-256color",
  });
});

test("from 2.6.4 a command also gets no colour, pager, editor or prompt", () => {
  const env = shellEnv("2.6.4");
  expect(env).toMatchObject({ AGENT: "1", OPENCODE: "1", OPENCODE_TERMINAL: "1", TERM: "dumb" });
  expect(env).toMatchObject({ NO_COLOR: "1", COLORTERM: "", PAGER: "cat", GIT_PAGER: "cat" });
  expect(env).toMatchObject({ GIT_EDITOR: "false", GIT_TERMINAL_PROMPT: "0", PIP_NO_INPUT: "1" });
});

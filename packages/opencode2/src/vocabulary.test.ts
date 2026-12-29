import { describe, expect, test } from "bun:test";
import { createValidator } from "./safety";
import {
  answeredIn,
  backgroundOf,
  kindOf,
  modelName,
  modelRef,
  patchPaths,
  requestKind,
  type ToolSite,
  toRequestCall,
  toToolCall,
  toToolResult,
} from "./vocabulary";

const validate = createValidator(() => {});
const session = { id: "ses_1" };
const site = (tool: string, input: unknown): ToolSite => ({
  tool,
  messageID: "msg_1",
  id: "call_1",
  agent: "build",
  input,
});

describe("the tool map", () => {
  test.each([
    ["shell", "shell"],
    ["edit", "edit"],
    ["write", "edit"],
    ["patch", "edit"],
    ["read", "read"],
    ["glob", "read"],
    ["grep", "read"],
    ["webfetch", "read"],
    ["websearch", "read"],
    ["question", "read"],
    ["skill", "other"],
    ["subagent", "delegate"],
    ["execute", "delegate"],
    ["automation_create", "schedule"],
    ["automation_list", "schedule"],
    ["automation_run", "schedule"],
    ["automation_update", "schedule"],
    ["opencode_session_create", "session"],
    ["opencode_session_prompt", "session"],
    ["opencode_session_rename", "other"],
    ["opencode_worktree_create", "other"],
  ])("%s is %s", (tool, kind) => {
    expect(kindOf(tool)).toEqual({ kind, known: true } as ReturnType<typeof kindOf>);
  });

  test("an unknown tool is other, and says it is unknown", () => {
    expect(kindOf("mcp_browser_click")).toEqual({ kind: "other", known: false });
  });

  test("an unknown tool on sessions is a session call, and still says it is unknown", () => {
    expect(kindOf("opencode_session_fork")).toEqual({ kind: "session", known: false });
  });
});

describe("a tool call", () => {
  test("a shell call runs in the session's directory, or its workdir resolved there", () => {
    const plain = toToolCall(site("shell", { command: "ls" }), session, "/repo", validate);
    const sub = toToolCall(
      site("shell", { command: "ls", workdir: "pkg" }),
      session,
      "/repo",
      validate
    );
    const abs = toToolCall(
      site("shell", { command: "ls", workdir: "/tmp" }),
      session,
      "/repo",
      validate
    );
    expect(plain).toEqual({
      id: "msg_1/call_1",
      step: "msg_1",
      session,
      tool: "shell",
      agent: "build",
      kind: "shell",
      command: "ls",
      cwd: "/repo",
    });
    expect(sub).toMatchObject({ cwd: "/repo/pkg" });
    expect(abs).toMatchObject({ cwd: "/tmp" });
  });

  test("edit and write name their path, resolved against the session's directory", () => {
    expect(toToolCall(site("edit", { path: "a.ts" }), session, "/repo", validate)).toMatchObject({
      kind: "edit",
      paths: ["/repo/a.ts"],
    });
    expect(
      toToolCall(site("write", { path: "/abs/b.ts" }), session, "/repo", validate)
    ).toMatchObject({ kind: "edit", paths: ["/abs/b.ts"] });
  });

  test("a patch names every file its headers add, update, delete or move to", () => {
    const patchText = [
      "*** Begin Patch",
      "*** Add File: new.ts",
      "+export {};",
      "*** Update File: src/old.ts",
      "*** Move to: src/moved.ts",
      "@@",
      "-a",
      "+b",
      "*** Delete File: gone.ts",
      "*** Update File: src/old.ts",
      "*** End Patch",
    ].join("\n");
    expect(patchPaths(patchText)).toEqual(["new.ts", "src/old.ts", "src/moved.ts", "gone.ts"]);
    expect(toToolCall(site("patch", { patchText }), session, "/repo", validate)).toMatchObject({
      paths: ["/repo/new.ts", "/repo/src/old.ts", "/repo/src/moved.ts", "/repo/gone.ts"],
    });
  });

  test("a script's call that starts a session is a session call of the caller's, its agent and prompt left behind", () => {
    const input = { agent: "general", prompt: "git push" };
    expect(toToolCall(site("opencode_session_create", input), session, "/repo", validate)).toEqual({
      id: "msg_1/call_1",
      step: "msg_1",
      session,
      tool: "opencode_session_create",
      agent: "build",
      kind: "session",
    });
  });

  test("a call whose arguments fail their schema is dropped", () => {
    expect(toToolCall(site("shell", { cmd: "ls" }), session, "/repo", validate)).toBeUndefined();
    expect(toToolCall(site("edit", {}), session, "/repo", validate)).toBeUndefined();
  });
});

describe("the answers to a question call", () => {
  const options = [{ label: "Keep it", description: "Both work until v2." }, { label: "Drop it" }];
  const input = {
    questions: [
      { question: "The old name?", header: "Name", options },
      { question: "Which pages?", header: "Pages", options: [], multiple: true },
    ],
  };
  const text = 'User has answered your questions: "The old name?"="Keep it"';
  const completed = (output: unknown) =>
    ({ status: "completed", result: { output, content: text } }) as const;

  test("come from the call's data, each with its question and the options it gave", () => {
    const outcome = completed({ answers: [["Keep it"], ["a.md", "b.md"]] });

    expect(answeredIn({ tool: "question", input }, outcome, validate)).toEqual([
      {
        question: "The old name?\n- Keep it: Both work until v2.\n- Drop it",
        answer: "Keep it",
      },
      { question: "Which pages?", answer: "a.md, b.md" },
    ]);
  });

  test("leave out a question that the user did not answer", () => {
    const outcome = completed({ answers: [[], ["a.md"]] });

    const answered = answeredIn({ tool: "question", input }, outcome, validate);

    expect(answered).toEqual([{ question: "Which pages?", answer: "a.md" }]);
  });

  test("are none for a failed call, another tool, or data that OMH can't read", () => {
    const answers = completed({ answers: [["Keep it"], []] });
    const failed = { status: "error", error: { message: "Nobody can answer" } } as const;

    expect(answeredIn({ tool: "question", input }, failed, validate)).toBeUndefined();
    expect(answeredIn({ tool: "read", input }, answers, validate)).toBeUndefined();
    expect(answeredIn({ tool: "question", input: {} }, answers, validate)).toBeUndefined();
    expect(answeredIn({ tool: "question", input }, completed(text), validate)).toBeUndefined();
  });
});

describe("a tool result", () => {
  test("a shell call reports its exit code, output and time in milliseconds", () => {
    const output = { exitCode: 2, output: "boom\n", wallTimeSeconds: 1.2345 };
    expect(toToolResult("shell", { status: "completed", result: { output } }, validate)).toEqual({
      exitCode: 2,
      output: "boom\n",
      ms: 1235,
    });
  });

  test("another tool reports its text content", () => {
    const content = [
      { type: "text", text: "line 1" },
      { type: "file", uri: "file:///a.png" },
      { type: "text", text: "line 2" },
    ];
    expect(toToolResult("read", { status: "completed", result: { content } }, validate)).toEqual({
      exitCode: null,
      output: "line 1\nline 2",
      ms: null,
    });
    expect(
      toToolResult("edit", { status: "completed", result: { content: "done" } }, validate)
    ).toMatchObject({ output: "done" });
  });
});

test.each([
  ["anthropic/claude-sonnet-5-5", { providerID: "anthropic", id: "claude-sonnet-5-5" }],
  ["openrouter/meta/llama", { providerID: "openrouter", id: "meta/llama" }],
  ["openrouter/meta/llama#high", { providerID: "openrouter", id: "meta/llama", variant: "high" }],
])("%s is a model, and is written back the same", (name, ref) => {
  expect(modelRef(name)).toEqual(ref);
  expect(modelName(ref)).toBe(name);
});

test.each(["sonnet", "/x", "x/", "x/#high", "x/y#"])("%s is no model", (name) => {
  expect(modelRef(name)).toBeUndefined();
});

test("the stopped session's own shells are given by their lines; every other job brings a report", () => {
  const jobs = [
    { kind: "shell", sessionID: "ses_1", command: "bun dev" },
    { kind: "shell", sessionID: "ses_1" },
    { kind: "subagent", sessionID: "ses_2" },
    { kind: "shell", sessionID: "ses_2", command: "bun test" },
    { kind: "codemode", sessionID: "ses_1" },
  ];
  expect(backgroundOf("ses_1", jobs, "2.6.7")).toEqual({ reports: 3, shells: ["bun dev", ""] });
  expect(backgroundOf("ses_1", [], "2.6.7")).toEqual({ reports: 0, shells: [] });
});

test("from 2.7.0 a subagent's shell brings no report of its own, since the subagent waits for it or left it as a server", () => {
  const jobs = [
    { kind: "shell", sessionID: "ses_child", command: "bun dev" },
    { kind: "subagent", sessionID: "ses_1" },
  ];
  expect(backgroundOf("ses_1", jobs, "2.7.0")).toEqual({ reports: 1, shells: ["bun dev"] });
  expect(backgroundOf("ses_1", jobs, "2.6.7")).toEqual({ reports: 2, shells: [] });
});

describe("a script's request to OpenCode's own API", () => {
  test("is the call that the tool for it would make, under an id of its own", () => {
    const check = {
      sessionID: "ses_1",
      action: "opencode_api",
      resources: ["POST /api/session"],
      source: { type: "tool", messageID: "msg_1", id: "call_1" },
      effect: "allow",
    } as unknown as Parameters<typeof toRequestCall>[0];
    expect(toRequestCall(check, { kind: "session", session, agent: "build" }, validate)).toEqual({
      id: "msg_1/call_1/POST /api/session",
      step: "msg_1",
      session,
      tool: "opencode_api",
      agent: "build",
      kind: "session",
    });
  });

  test.each([
    ["POST /api/session/ses_1/prompt", "session"],
    ["POST /api/session/ses_1/agent", "session"],
    ["POST /api/session/ses_1/form/frm_1/reply", "session"],
    ["PATCH /api/session/ses_1/inbox/msg_1", "session"],
    ["DELETE /api/session/ses_1", "session"],
    ["POST /api/experimental/session/ses_1/new-in-a-patch", "session"],
    ["POST /api/experimental/automation", "schedule"],
    ["POST /api/experimental/automation/aut_1/run", "schedule"],
    ["PATCH /api/project/prj_1", "schedule"],
    ["GET /api/session", undefined],
    ["GET /api/experimental/automation", undefined],
    ["GET /api/project", undefined],
    ["POST /api/worktree", undefined],
    ["POST /api/experimental/generate/image", undefined],
  ])("%s is a call of kind %p", (request, kind) => {
    const read = requestKind({ action: "opencode_api", resources: [request] });
    expect(read).toBe(kind as "session");
  });

  test("is the only permission check that is a call", () => {
    expect(requestKind({ action: "shell", resources: ["POST /api/session"] })).toBeUndefined();
  });
});

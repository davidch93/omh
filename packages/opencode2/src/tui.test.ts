import { expect, test } from "bun:test";
import type { OpenCodeEvent } from "@opencode/client";
import type { Plugin } from "@opencode/plugin/tui";
import { METADATA } from "./metadata";
import plugin from "./tui";

type FormCreated = Extract<OpenCodeEvent, { type: "form.created" }>;

/** The TUI's data store: what the plugin listens to, and each call it makes, in order. */
async function tui(sync: () => Promise<void> = async () => {}) {
  const calls: string[] = [];
  const handlers = new Set<(event: FormCreated) => void>();
  const data = {
    on: (type: string, handler: (event: FormCreated) => void) => {
      expect(type).toBe("form.created");
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    session: {
      form: {
        invalidate: (sessionID: string) => calls.push(`invalidate ${sessionID}`),
        sync: (sessionID: string) => {
          calls.push(`sync ${sessionID}`);
          return sync();
        },
      },
    },
  };
  const stop = await plugin.setup({ data } as unknown as Plugin.Context);
  const emit = (event: Partial<FormCreated>, metadata: object = METADATA) => {
    const form = { id: "frm_1", sessionID: "ses_1", title: "Still red", fields: [], metadata };
    for (const handler of handlers) {
      handler({ id: "evt_1", type: "form.created", data: { form }, ...event } as FormCreated);
    }
  };
  return { calls, handlers, emit, stop };
}

test("reads the session's forms again for a question announced without a location", async () => {
  const { calls, emit } = await tui();
  emit({});
  // A read the TUI still holds as fresh would be served from before the question.
  expect(calls).toEqual(["invalidate ses_1", "sync ses_1"]);
});

test("leaves the form the TUI took itself, and another plugin's", async () => {
  const { calls, emit } = await tui();
  emit({ location: { directory: "/project" } });
  emit({}, { source: "another" });
  emit({}, {});
  expect(calls).toEqual([]);
});

test("a read that fails never reaches the TUI", async () => {
  const unhandled: unknown[] = [];
  const note = (error: unknown) => unhandled.push(error);
  process.on("unhandledRejection", note);
  const { emit } = await tui(() => Promise.reject(new Error("offline")));
  emit({});
  // Not a form OMH can read: a later release may change the payload.
  expect(() => emit({ data: {} as FormCreated["data"] })).not.toThrow();
  await new Promise((resolve) => setImmediate(resolve));
  process.off("unhandledRejection", note);
  expect(unhandled).toEqual([]);
});

test("shows the question also from a checkout, where the TUI hands out nothing to draw with", async () => {
  await expect(import("@opentui/solid")).rejects.toThrow("@opentui/solid");
  const { calls, emit } = await tui();
  emit({});
  expect(calls).toHaveLength(2);
});

test("stops listening when the plugin stops", async () => {
  const { handlers, stop } = await tui();
  expect(handlers.size).toBe(1);
  stop();
  expect(handlers.size).toBe(0);
});

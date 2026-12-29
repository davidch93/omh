// Test-only entry, `@omh/core/testing`. Production code never imports it: the boundary test checks.
// The helpers are in `testing/`, where `gate.ts`, `review.ts` and `ship.ts` serve the suites of one feature alone.
export type { FakeExec, FakeHelper, FakeScripts } from "./host/fake";
export { createFakeHost } from "./host/fake";
export { CRITIC_PERMISSIONS, READ_ONLY } from "./readonly";
export * from "./testing/repo";
export * from "./testing/session";
export * from "./testing/start";
export * from "./testing/state";

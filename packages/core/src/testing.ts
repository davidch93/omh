// Test-only entry, `@omh/core/testing`. Production code never imports it: the boundary test checks.
export type {
  FakeCall,
  FakeDriver,
  FakeExec,
  FakeHelper,
  FakeHost,
  FakeScripts,
  ToolBeforeOutcome,
} from "./host/fake";
export { createFakeHost } from "./host/fake";

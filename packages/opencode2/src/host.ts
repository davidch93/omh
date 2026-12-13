import type { HostPort } from "@omh/core";

/**
 * Stands in for the OpenCode adapter until #9 builds it on the plugin SDK. No module registers yet,
 * so nothing calls it, and a call that comes early fails loudly instead of doing nothing.
 */
export function createOpenCodeHost(): HostPort {
  return {
    onUserPrompt: async () => missing("onUserPrompt"),
    onToolBefore: async () => missing("onToolBefore"),
    onToolAfter: async () => missing("onToolAfter"),
    onIdle: async () => missing("onIdle"),
    onContext: async () => missing("onContext"),
    onCompaction: async () => missing("onCompaction"),
    onUsage: async () => missing("onUsage"),
    registerCommand: async () => missing("registerCommand"),
    registerAgent: async () => missing("registerAgent"),
    transformAgent: async () => missing("transformAgent"),
    postNotice: async () => missing("postNotice"),
    setPinned: async () => missing("setPinned"),
    clearPinned: async () => missing("clearPinned"),
    ask: async () => missing("ask"),
    interrupt: async () => missing("interrupt"),
    createHelper: async () => missing("createHelper"),
    exec: async () => missing("exec"),
    hasOpenQuestion: async () => missing("hasOpenQuestion"),
    activeGoal: async () => missing("activeGoal"),
    lastReply: async () => missing("lastReply"),
  };
}

function missing(method: keyof HostPort): never {
  throw new Error(`OMH: HostPort.${method} is not built on OpenCode yet (#9)`);
}

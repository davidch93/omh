import { start } from "@omh/core";

/**
 * The plugin OpenCode 2 loads. The host calls `setup` again on every reload, after running the
 * cleanup the previous `setup` returned.
 */
export default {
  id: "omh",
  setup: () => start(),
};

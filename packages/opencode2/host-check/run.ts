// `bun run host-check [path/to/opencode]`: runs every check against a private OpenCode server and
// prints one line per check. It exits 1 if any fails, and then keeps the run's directory to read.
import { rmSync } from "node:fs";
import { SUPPORTED_HOSTS, supportOf } from "../src/version";
import { CHECKS } from "./checks";
import { releaseOf } from "./seen";
import { type Env, startEnv } from "./server";

const opencode = Bun.argv[2] ?? "opencode";
let env: Env;
try {
  env = await startEnv(opencode);
} catch (error) {
  const why = error instanceof Error ? error.message : String(error);
  console.log(`The host check could not start OpenCode (${opencode}): ${why}`);
  process.exit(1);
}

// Ctrl-C stops the server too, which would otherwise outlive the check.
process.once("SIGINT", () => {
  void env.stop().finally(() => process.exit(130));
});

console.log(`${env.version}; the adapter supports ${SUPPORTED_HOSTS}.`);
const { kind } = supportOf(releaseOf(env));
if (kind === "refused") {
  console.log("Outside that range OMH would refuse to load; the checks run anyway.");
}
if (kind === "untested") {
  console.log("OMH loads on this newer release, and tells the user that it is untested there.");
}

let failed = 0;
try {
  for (const check of CHECKS) {
    const started = Date.now();
    try {
      await check.run(env);
      console.log(`ok    ${check.name} (${Date.now() - started} ms)`);
    } catch (error) {
      failed += 1;
      const why = error instanceof Error ? error.message : String(error);
      console.log(`FAIL  ${check.name}\n      ${why}`);
    }
  }
} finally {
  await env.stop();
}

if (failed > 0) {
  console.log(`${failed} of ${CHECKS.length} failed. The run's files are in ${env.root}`);
  process.exit(1);
}
rmSync(env.root, { recursive: true, force: true });
console.log(`All ${CHECKS.length} checks passed.`);

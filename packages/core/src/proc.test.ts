import { expect, test } from "bun:test";
import { run } from "./proc";

const cwd = import.meta.dir;

test("captures the exit code and both streams, and a non-zero exit is a result", async () => {
  const result = await run(["sh", "-c", "echo out; echo err >&2; exit 3"], {
    cwd,
    timeoutMs: 5_000,
  });

  expect(result).toMatchObject({ exitCode: 3, stdout: "out\n", stderr: "err\n", timedOut: false });
});

test("passes stdin, the working directory and extra environment", async () => {
  const result = await run(["sh", "-c", 'cat; pwd; printf %s "$OMH_PROBE"'], {
    cwd: "/",
    timeoutMs: 5_000,
    env: { OMH_PROBE: "set" },
    stdin: "piped\n",
  });

  expect(result.stdout).toBe("piped\n/\nset");
});

test("never hands an argument to a shell", async () => {
  const result = await run(["printf", "%s", "$HOME; echo injected"], { cwd, timeoutMs: 5_000 });

  expect(result.stdout).toBe("$HOME; echo injected");
});

test("a timeout kills the process and its children, and resolves within a second", async () => {
  // The trailing command keeps `sh` alive as a parent, so `sleep` is its child.
  const result = await run(["sh", "-c", "sleep 5; echo late"], { cwd, timeoutMs: 100 });

  expect(result).toMatchObject({ exitCode: null, stdout: "", timedOut: true });
  expect(result.ms).toBeLessThan(1_000);
});

test("a process left running in the background does not hold the result", async () => {
  const result = await run(["sh", "-c", "sleep 5 & echo started"], { cwd, timeoutMs: 5_000 });

  expect(result).toMatchObject({ exitCode: 0, stdout: "started\n", timedOut: false });
  expect(result.ms).toBeLessThan(1_000);
});

test("a process that leaves the group cannot hold the result open", async () => {
  // A detached grandchild keeps the inherited stdout open after its parent exits.
  const leaver =
    "Bun.spawn(['sleep', '3'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref();";
  const result = await run([process.execPath, "-e", `${leaver} console.log("started")`], {
    cwd,
    timeoutMs: 10_000,
  });

  expect(result).toMatchObject({ exitCode: 0, stdout: "started\n", timedOut: false });
  expect(result.ms).toBeLessThan(2_000);
});

test("a timeout longer than a timer can hold still waits", async () => {
  const result = await run(["sh", "-c", "sleep 0.1; echo done"], { cwd, timeoutMs: Infinity });

  expect(result).toMatchObject({ exitCode: 0, stdout: "done\n", timedOut: false });
});

test("a command that cannot start is a result, not a throw", async () => {
  const result = await run(["omh-no-such-command"], { cwd, timeoutMs: 5_000 });

  expect(result.exitCode).toBeNull();
  expect(result.timedOut).toBe(false);
  expect(result.stderr).not.toBe("");
});

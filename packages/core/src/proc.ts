// The one module that starts a process (rule 5), with a timeout and a cap on its output.

export interface RunOptions {
  cwd: string;
  timeoutMs: number;
  /** Set on top of the inherited environment. `undefined` removes an inherited variable. */
  env?: Record<string, string | undefined>;
  /** `false` inherits nothing, so `env` is the whole environment. */
  inherit?: boolean;
  /** Aborting ends the process and its group, as a timeout does, but `timedOut` stays false. */
  signal?: AbortSignal | undefined;
  /** Per stream; past it the oldest bytes are dropped and `truncated` is set. `Infinity` keeps all. */
  maxOutputBytes?: number;
}

export interface RunResult {
  /**
   * `null` when the process timed out, was aborted or crashed, or never started. Also when it exited
   * with a code of its own on being ended: it did not get to its end.
   */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut: boolean;
  /** A stream passed `maxOutputBytes` and lost its start. Its end, where a check's summary is, stays. */
  truncated: boolean;
}

/** The longest delay a timer takes; a longer one, or `NaN`, would fire at once with a warning. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** How long a process group that is ended may clean up, such as let go of a lock, before it is killed. */
const GRACE_MS = 2_000;
const GRACE_POLL_MS = 10;
/** How long output is still read once the process group is gone. */
const DRAIN_MS = 200;
/** OMH runs inside the host's process, so a check that floods its output must not exhaust it. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/**
 * Starts `argv` without a shell; a caller that needs one passes `["sh", "-c", script]` itself.
 * One that times out or is aborted is asked to end, with its process group, and killed if it doesn't
 * (`endGroup`). Anything that a process leaves running in its group when it exits by itself is killed at
 * once. A process that left the group may still hold the pipes, so reading stops `DRAIN_MS` later.
 */
export async function run(argv: readonly string[], options: RunOptions): Promise<RunResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const { signal } = options;
  const child = signal?.aborted ? new Error("aborted before it started") : spawn(argv, options);
  if (child instanceof Error) {
    const stderr = child.message;
    return { exitCode: null, stdout: "", stderr, ms: elapsed(), timedOut: false, truncated: false };
  }

  const limit = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
  const stdout = capture(child.stdout, limit);
  const stderr = capture(child.stderr, limit);
  let timedOut = false;
  let ending: Promise<void> | undefined;
  const end = () => {
    ending ??= endGroup(child);
  };
  const timer = setTimeout(() => {
    // A process that exited just as the timer fired did not time out.
    if (child.exitCode !== null) return;
    timedOut = true;
    end();
  }, Math.min(options.timeoutMs, MAX_TIMER_MS) || 0);
  signal?.addEventListener("abort", end, { once: true });
  await child.exited;
  clearTimeout(timer);
  signal?.removeEventListener("abort", end);
  await ending;
  signalGroup(child, "SIGKILL");
  await within(DRAIN_MS, Promise.all([stdout.done, stderr.done]));
  const out = stdout.stop();
  const err = stderr.stop();

  return {
    exitCode: ending ? null : child.exitCode,
    stdout: out.text,
    stderr: err.text,
    ms: elapsed(),
    timedOut,
    truncated: out.truncated || err.truncated,
  };
}

type Child = Bun.Subprocess<"ignore", "pipe", "pipe">;

function spawn(argv: readonly string[], options: RunOptions): Child | Error {
  try {
    return Bun.spawn([...argv], {
      cwd: options.cwd,
      env: environment(options.inherit === false ? {} : process.env, options.env),
      // Or the child would read from the host's terminal.
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // Its own process group, so one signal reaches every process it starts.
      detached: true,
    });
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

function environment(
  base: Record<string, string | undefined>,
  changes: RunOptions["env"]
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries({ ...base, ...changes })) {
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/**
 * Asks the group to end, and kills what is left of it after `GRACE_MS`. It waits for the whole group:
 * the shell of a line such as `cd web && ./check.sh` ends at once, and the script below it cleans up.
 */
async function endGroup(child: Child): Promise<void> {
  signalGroup(child, "SIGTERM");
  const deadline = performance.now() + GRACE_MS;
  while (groupRuns(child) && performance.now() < deadline) await Bun.sleep(GRACE_POLL_MS);
  signalGroup(child, "SIGKILL");
}

function signalGroup(child: Child, signal: "SIGTERM" | "SIGKILL"): void {
  try {
    process.kill(-child.pid, signal);
  } catch {
    // The group is already gone, or the platform has no process groups.
    child.kill(signal);
  }
}

function groupRuns(child: Child): boolean {
  try {
    return process.kill(-child.pid, 0);
  } catch {
    return false;
  }
}

interface Captured {
  text: string;
  truncated: boolean;
}

/** Reads a stream as it arrives, so `stop()` can return what came before the pipe closed. */
function capture(
  stream: ReadableStream<Uint8Array>,
  limit: number
): { done: Promise<void>; stop: () => Captured } {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let truncated = false;
  const read = async () => {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      chunks.push(chunk.value);
      kept += chunk.value.byteLength;
      if (kept > limit) {
        dropOldest(chunks, kept - limit);
        kept = limit;
        truncated = true;
      }
    }
  };
  return {
    done: read().catch(() => undefined),
    stop: () => {
      reader.cancel().catch(() => undefined);
      return { text: Buffer.concat(chunks).toString("utf8"), truncated };
    },
  };
}

function dropOldest(chunks: Uint8Array[], bytes: number): void {
  let left = bytes;
  for (let first = chunks[0]; first && left > 0; first = chunks[0]) {
    if (first.byteLength > left) {
      chunks[0] = first.subarray(left);
      return;
    }
    chunks.shift();
    left -= first.byteLength;
  }
}

async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: Timer | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work, deadline]);
  clearTimeout(timer);
}

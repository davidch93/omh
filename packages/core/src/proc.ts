export interface RunOptions {
  cwd: string;
  timeoutMs: number;
  /** Set on top of the inherited environment. `undefined` removes an inherited variable. */
  env?: Record<string, string | undefined>;
  /** `false` starts from no environment, so `env` is the whole of it. */
  inherit?: boolean;
  /** Without it the child's stdin is closed, so it never reads from the host's terminal. */
  stdin?: string;
  /** Aborting kills the process and its group, as a timeout does, but `timedOut` stays false. */
  signal?: AbortSignal | undefined;
  /** Per stream; past it the oldest bytes are dropped and `truncated` is set. `Infinity` keeps all. */
  maxOutputBytes?: number;
}

export interface RunResult {
  /** `null` when a signal ended the process (a timeout, an abort or a crash), or it never started. */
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
/** How long output is still read once the process group is gone. */
const DRAIN_MS = 200;
/** OMH runs inside the host's process, so a check that floods its output must not exhaust it. */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/**
 * Starts `argv` without a shell; a caller that needs one passes `["sh", "-c", script]` itself.
 * Once the process exits, times out or is aborted, anything it left running in its process group is
 * killed. A process that left the group may still hold the pipes, so reading stops `DRAIN_MS` later.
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
  let fired = false;
  const timer = setTimeout(() => {
    fired = true;
    killGroup(child);
  }, Math.min(options.timeoutMs, MAX_TIMER_MS) || 0);
  const abort = () => killGroup(child);
  signal?.addEventListener("abort", abort, { once: true });
  await child.exited;
  clearTimeout(timer);
  signal?.removeEventListener("abort", abort);
  killGroup(child);
  await within(DRAIN_MS, Promise.all([stdout.done, stderr.done]));
  const out = stdout.stop();
  const err = stderr.stop();

  return {
    exitCode: child.exitCode,
    stdout: out.text,
    stderr: err.text,
    ms: elapsed(),
    // A process that exited just as the timer fired did not time out.
    timedOut: fired && child.exitCode === null,
    truncated: out.truncated || err.truncated,
  };
}

type Child = Bun.Subprocess<"ignore" | Uint8Array, "pipe", "pipe">;

function spawn(argv: readonly string[], options: RunOptions): Child | Error {
  try {
    return Bun.spawn([...argv], {
      cwd: options.cwd,
      env: environment(options.inherit === false ? {} : process.env, options.env),
      stdin: options.stdin === undefined ? "ignore" : new TextEncoder().encode(options.stdin),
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

function killGroup(child: Child): void {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is already gone, or the platform has no process groups.
    child.kill("SIGKILL");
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

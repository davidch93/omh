export interface RunOptions {
  cwd: string;
  timeoutMs: number;
  /** Added to the inherited environment. */
  env?: Record<string, string>;
  /** Without it the child's stdin is closed, so it never reads from the host's terminal. */
  stdin?: string;
}

export interface RunResult {
  /** `null` when the process did not exit by itself: it timed out, was killed, or never started. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut: boolean;
}

/** The longest delay a timer takes; a longer one, or `NaN`, would fire at once with a warning. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** How long output is still read once the process group is gone. */
const DRAIN_MS = 200;

/**
 * Starts `argv` without a shell; a caller that needs one passes `["sh", "-c", script]` itself.
 * Once the process exits or times out, anything it left running in its process group is killed.
 * A process that left the group may still hold the pipes, so reading stops `DRAIN_MS` later.
 */
export async function run(argv: readonly string[], options: RunOptions): Promise<RunResult> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const child = spawn(argv, options);
  if (child instanceof Error) {
    return { exitCode: null, stdout: "", stderr: child.message, ms: elapsed(), timedOut: false };
  }

  const stdout = drain(child.stdout);
  const stderr = drain(child.stderr);
  let fired = false;
  const timer = setTimeout(() => {
    fired = true;
    killGroup(child);
  }, Math.min(options.timeoutMs, MAX_TIMER_MS) || 0);
  await child.exited;
  clearTimeout(timer);
  killGroup(child);
  await within(DRAIN_MS, Promise.all([stdout.done, stderr.done]));

  return {
    exitCode: child.exitCode,
    stdout: stdout.stop(),
    stderr: stderr.stop(),
    ms: elapsed(),
    // A process that exited just as the timer fired did not time out.
    timedOut: fired && child.exitCode === null,
  };
}

type Child = Bun.Subprocess<"ignore" | Uint8Array, "pipe", "pipe">;

function spawn(argv: readonly string[], options: RunOptions): Child | Error {
  try {
    return Bun.spawn([...argv], {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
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

function killGroup(child: Child): void {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is already gone, or the platform has no process groups.
    child.kill("SIGKILL");
  }
}

/** Reads a stream as it arrives, so `stop()` can return what came before the pipe closed. */
function drain(stream: ReadableStream<Uint8Array>): { done: Promise<void>; stop: () => string } {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const read = async () => {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      text += decoder.decode(chunk.value, { stream: true });
    }
  };
  return {
    done: read().catch(() => undefined),
    stop: () => {
      reader.cancel().catch(() => undefined);
      return text + decoder.decode();
    },
  };
}

async function within(ms: number, work: Promise<unknown>): Promise<void> {
  let timer: Timer | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([work, deadline]);
  clearTimeout(timer);
}

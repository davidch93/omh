// The trace: `<dir>/events.jsonl`, one JSON row per line, append-only. `/map`, the metrics report
// and the bench read it, and this module is the only reader and writer of the file.
import { Buffer } from "node:buffer";
import { createReadStream } from "node:fs";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { isMissing, messageOf } from "../errors";
import { privateDir } from "../paths";
import { TRACE_VERSION, type TraceEntry, type TraceRow, TraceRowSchema } from "./rows";

/** In UTF-8 bytes, as JSON writes them, so an escaped character counts its whole escape. */
export const TRACE_LIMITS = {
  /**
   * A line, its newline included. One append writes each row whole, so concurrent sessions never
   * interleave a line, and the cap keeps that append small on any file system.
   */
  rowBytes: 4_096,
  detailBytes: 1_024,
} as const;

/** Cut text ends with it. */
const MARK = "…";

export interface TraceFailed {
  kind: "failed";
  reason: string;
}

/** A quest's number counts within its session, so `quest` needs `session`. */
export type TraceFilter = {
  /** Epoch ms: rows written at or after it. */
  since?: number;
} & ({ session?: string; quest?: never } | { session: string; quest: number });

export interface Trace {
  /**
   * Writes `entry` as one line, creating the directory if need be. Text past a cap is cut, never
   * refused: `detail` to `detailBytes`, then, while the line passes `rowBytes`, the `detail`, a
   * ship's or fault's `reason` and the `command`, in that order.
   *
   * Never rejects, so no caller's control flow depends on the trace: a throw would let a push
   * past the ship guard's refusal (rule 7) and skip the effects of a saved transition. A failed
   * write, a row still past `rowBytes`, and an entry that breaks the schema, a bug that its
   * writer's tests catch by reading the trace back, are each `failed`, and nothing is written.
   */
  append(entry: TraceEntry): Promise<{ kind: "ok" } | TraceFailed>;
  /**
   * The rows that match, in file order, read a chunk at a time. `skipped` counts each line that is
   * no row, whatever the filter. A last line with no newline is still being written, or a crash cut
   * it short: it is neither a row nor skipped. The next append lands on that line, and its row
   * still counts. A missing file has no rows.
   */
  read(
    filter?: TraceFilter
  ): Promise<{ kind: "ok"; rows: TraceRow[]; skipped: number } | TraceFailed>;
}

export function createTrace(dir: string): Trace {
  const file = join(dir, "events.jsonl");
  return {
    append: async (entry) => {
      const parsed = TraceRowSchema.safeParse({ ...entry, v: TRACE_VERSION });
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join(".")}: ${i.message}`)
          .join("; ");
        return { kind: "failed", reason: `a ${entry.kind} row breaks the schema: ${issues}` };
      }
      const row = fit(parsed.data);
      const bytes = lineBytes(row);
      if (bytes > TRACE_LIMITS.rowBytes) {
        const reason = `a ${row.kind} row takes ${bytes} bytes with its text cut, past ${TRACE_LIMITS.rowBytes}`;
        return { kind: "failed", reason };
      }
      try {
        await write(dir, file, `${JSON.stringify(row)}\n`);
        return { kind: "ok" };
      } catch (failure) {
        return { kind: "failed", reason: messageOf(failure) };
      }
    },
    read: async (filter = {}) => {
      const rows: TraceRow[] = [];
      let skipped = 0;
      try {
        for await (const line of linesOf(file)) {
          const { row, torn } = parseLine(line);
          if (torn) skipped++;
          if (row !== undefined && matches(row, filter)) rows.push(row);
        }
      } catch (failure) {
        return { kind: "failed", reason: messageOf(failure) };
      }
      return { kind: "ok", rows, skipped };
    },
  };
}

async function write(dir: string, file: string, line: string): Promise<void> {
  const append = () => appendFile(file, line, { mode: 0o600 });
  try {
    await append();
  } catch (failure) {
    if (!isMissing(failure)) throw failure;
    await privateDir(dir);
    await append();
  }
}

/** Cuts the row's text to the caps, at a code point. */
function fit(row: TraceRow): TraceRow {
  let out: TraceRow =
    row.detail === undefined ? row : { ...row, detail: cut(row.detail, TRACE_LIMITS.detailBytes) };
  if (out.detail !== undefined) out = { ...out, detail: trim(out.detail, out) };
  if ((out.kind === "ship" || out.kind === "fault") && out.reason !== undefined) {
    out = { ...out, reason: trim(out.reason, out) };
  }
  if (out.kind === "ship" || out.kind === "receipt") {
    out = { ...out, command: trim(out.command, out) };
  }
  return out;
}

/** `text`, a field of `row`, cut by as much as the row's line passes its cap. */
function trim(text: string, row: TraceRow): string {
  const over = lineBytes(row) - TRACE_LIMITS.rowBytes;
  return over > 0 ? cut(text, jsonBytes(text) - over) : text;
}

/** The longest start of `text` that fits `maxBytes` with the mark after it. */
function cut(text: string, maxBytes: number): string {
  if (jsonBytes(text) <= maxBytes) return text;
  let bytes = jsonBytes(MARK);
  let end = 0;
  // Each code unit takes at least a byte, so no more than `maxBytes` of them fit.
  for (const char of text.slice(0, Math.max(0, maxBytes))) {
    bytes += jsonBytes(char);
    if (bytes > maxBytes) break;
    end += char.length;
  }
  return `${text.slice(0, end)}${MARK}`;
}

/** Quotes left out. */
const jsonBytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2;
const lineBytes = (row: TraceRow) => Buffer.byteLength(JSON.stringify(row)) + 1;

/** The file's lines that end in a newline, a chunk at a time. A missing file has none. */
async function* linesOf(file: string): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let partial = "";
  try {
    for await (const chunk of createReadStream(file)) {
      const text = decoder.decode(chunk, { stream: true });
      const end = text.lastIndexOf("\n");
      if (end === -1) {
        partial += text;
        continue;
      }
      yield* `${partial}${text.slice(0, end)}`.split("\n");
      partial = text.slice(end + 1);
    }
  } catch (failure) {
    if (!isMissing(failure)) throw failure;
  }
}

/**
 * How every line starts, since the schema puts `v` first. JSON escapes each quote inside a string,
 * so nothing else in a line reads so.
 */
const ROW_START = '{"v":';

/**
 * A line's row, and whether some of it is no row. A write cut short by a crash or a full disk ends
 * with no newline, so the next row is appended to its line: that row is kept, the start skipped.
 */
function parseLine(line: string): { row: TraceRow | undefined; torn: boolean } {
  const row = parseRow(line);
  if (row !== undefined) return { row, torn: false };
  const start = line.lastIndexOf(ROW_START);
  return { row: start > 0 ? parseRow(line.slice(start)) : undefined, torn: true };
}

function parseRow(line: string): TraceRow | undefined {
  try {
    return TraceRowSchema.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}

const matches = (row: TraceRow, { session, quest, since }: TraceFilter) =>
  (session === undefined || row.session === session) &&
  (quest === undefined || row.quest === quest) &&
  (since === undefined || row.ts >= since);

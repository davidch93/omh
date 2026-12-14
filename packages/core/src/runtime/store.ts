// The run store: one JSON file per session under `<dir>/runs/`, and the only reader and writer of
// that format. Only `runtime/` imports it, so the runner stays the one writer of state.
import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { QUEST_VERSION, type QuestState, QuestStateSchema } from "../graph/quest";

/** How long `prune` keeps a file of `runs/` that nothing has written. */
export const RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1_000;

export interface Store {
  /**
   * Never throws. A file this version cannot read is set aside, as `<session>.v<N>.bak` when
   * another version wrote it and `<session>.invalid.bak` otherwise, and the session starts afresh.
   * So no save overwrites a file the store could not read.
   */
  load(session: string): Promise<QuestState | undefined>;
  /**
   * Atomic: after a crash the file holds the previous state or this one. It throws on a failed
   * write, and on a state that breaks its schema, a bug, so it never writes a file `load` would set
   * aside.
   */
  save(state: QuestState): Promise<void>;
  /**
   * Removes the run files, backups and stray temp files that nothing has written for
   * `RUN_RETENTION_MS` before `now`, so `runs/` does not grow with every session. A session resumed
   * after that starts afresh. Never throws: a file it cannot read or remove stays.
   */
  prune(now: number): Promise<void>;
}

export interface StoreOptions {
  /** Injected so a test can crash a save between its write and its rename. */
  rename?: (from: string, to: string) => Promise<void>;
}

type Read =
  { kind: "state"; state: QuestState } | { kind: "none" } | { kind: "unreadable"; backup: string };

export function createStore(dir: string, options: StoreOptions = {}): Store {
  const runs = join(dir, "runs");
  const move = options.rename ?? rename;
  // Encoded, so a session id never names a path outside `runs/`.
  const file = (session: string, suffix: string) =>
    join(runs, `${encodeURIComponent(session)}${suffix}`);

  return {
    load: async (session) => {
      const path = file(session, ".json");
      const read = await readState(path);
      if (read.kind === "state") return read.state;
      if (read.kind === "unreadable") {
        await move(path, file(session, read.backup)).catch(() => undefined);
      }
      return undefined;
    },
    save: async (state) => {
      const text = JSON.stringify(QuestStateSchema.parse(state));
      const path = file(state.session, ".json");
      const temp = `${path}.${randomUUID()}.tmp`;
      await mkdir(runs, { recursive: true });
      try {
        await writeSynced(temp, text);
        await move(temp, path);
      } catch (failure) {
        await rm(temp, { force: true });
        throw failure;
      }
    },
    prune: async (now) => {
      const names = await readdir(runs).catch(() => []);
      await Promise.all(
        names.filter((name) => OWN.test(name)).map((name) => removeIfStale(join(runs, name), now))
      );
    },
  };
}

/** What `save` and `load` leave in `runs/`: a state, a set-aside file, or a temp file a kill left. */
const OWN = /\.(json|bak|tmp)$/;

async function removeIfStale(path: string, now: number): Promise<void> {
  try {
    const file = await stat(path);
    if (file.isFile() && now - file.mtimeMs >= RUN_RETENTION_MS) await rm(path, { force: true });
  } catch {
    // Gone already, or unreadable: either way there is nothing to do until the next start.
  }
}

async function readState(path: string): Promise<Read> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (failure) {
    return isMissing(failure) ? { kind: "none" } : { kind: "unreadable", backup: ".invalid.bak" };
  }
  const json = parseJson(text);
  const v = typeof json === "object" && json !== null && "v" in json ? json.v : undefined;
  if (typeof v === "number" && Number.isInteger(v) && v !== QUEST_VERSION) {
    return { kind: "unreadable", backup: `.v${v}.bak` };
  }
  const parsed = QuestStateSchema.safeParse(json);
  return parsed.success
    ? { kind: "state", state: parsed.data }
    : { kind: "unreadable", backup: ".invalid.bak" };
}

const isMissing = (failure: unknown) =>
  typeof failure === "object" && failure !== null && "code" in failure && failure.code === "ENOENT";

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function writeSynced(path: string, text: string): Promise<void> {
  const handle = await open(path, "wx");
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

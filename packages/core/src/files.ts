// How OMH writes a file, and the only module that does: for the user's account alone, since OMH's
// files hold the user's prompts and the project's output (#133). Each format stays with its owner.
import { randomUUID } from "node:crypto";
import { appendFile, chmod, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { isMissing } from "./errors";

/** The control: another account can open nothing in a directory it can't enter. */
const DIRECTORY = 0o700;
/** For the day the user copies a file out of there. */
const FILE = 0o600;

/** Appends `text` in one write. It makes the file if need be, and each directory it lacks. */
export async function appendPrivate(path: string, text: string): Promise<void> {
  const append = () => appendFile(path, text, { mode: FILE });
  try {
    await append();
  } catch (failure) {
    if (!isMissing(failure)) throw failure;
    await makeDir(dirname(path));
    await append();
  }
}

/**
 * Atomic: after a crash the file holds its previous text or `text`. The file it replaces may have
 * been open to others, and the new one is not. `move` is injected so a test can crash before it.
 */
export async function replacePrivate(
  path: string,
  text: string,
  move: (from: string, to: string) => Promise<void> = rename
): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  await makeDir(dirname(path));
  try {
    await writeSynced(temp, text);
    await move(temp, path);
  } catch (failure) {
    await rm(temp, { force: true });
    throw failure;
  }
}

/**
 * Shuts every other account out of a directory that was made without the mode. Never throws: there
 * may be none yet, and a file system without modes refuses.
 */
export async function restrictDir(dir: string): Promise<void> {
  await chmod(dir, DIRECTORY).catch(() => undefined);
}

/** `recursive` gives the mode to each directory it makes, and leaves one that is there as it is. */
async function makeDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: DIRECTORY });
}

async function writeSynced(path: string, text: string): Promise<void> {
  const handle = await open(path, "wx", FILE);
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}

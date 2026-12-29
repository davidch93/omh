// The OpenCode releases the adapter supports. docs/reference/host-facts.md has what its hooks do, one
// of them experimental, and a host change there may not fail to compile: a payload that no longer
// parses is dropped, and OMH's guards stop holding without a word. So on a later release of the same
// major OMH loads and tells the user that it is untested there (#221): refusing would leave every push
// unchecked. Anywhere else the load fails, and OpenCode shows the user why. The range widens once
// `bun run host-check` passes on the new release (docs/how-to/check-an-opencode-release.md).

/**
 * The first release tested, and the first that is not: always a minor of the newest major tested.
 * `engines.opencode` states the same, for people to read: OpenCode doesn't enforce it.
 */
const FROM = [2, 5, 1] as const;
const BELOW = [2, 8, 0] as const;

export const SUPPORTED_HOSTS = `>=${FROM.join(".")} <${BELOW.join(".")}`;

const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)(-.+)?$/;

export type HostSupport =
  | { kind: "tested" }
  /** Newer than any release tested: OMH loads, and says so in each session. */
  | { kind: "untested" }
  | { kind: "refused"; reason: string };

/**
 * What OMH does on a host that reports `version`. A pre-release of the first release came before it,
 * and one of the next minor is that minor's.
 */
export function supportOf(version: string): HostSupport {
  const parsed = parse(version);
  if (parsed && atLeast(version, FROM)) {
    if (compare(parsed.parts, BELOW) < 0) return { kind: "tested" };
    if (parsed.parts[0] === BELOW[0]) return { kind: "untested" };
  }
  const reason = `OMH did not load: it supports OpenCode ${SUPPORTED_HOSTS}, and this is OpenCode ${version}. Sessions run without OMH.`;
  return { kind: "refused", reason };
}

/** Whether `version` is `release` or a later one. A pre-release comes before its release. */
export function atLeast(version: string, release: readonly number[]): boolean {
  const parsed = parse(version);
  if (!parsed) return false;
  const from = compare(parsed.parts, release);
  return from > 0 || (from === 0 && parsed.pre === undefined);
}

function parse(version: string): { parts: number[]; pre: string | undefined } | undefined {
  const release = RELEASE.exec(version);
  if (!release) return undefined;
  const [, major, minor, patch, pre] = release;
  return { parts: [major, minor, patch].map(Number), pre };
}

function compare(a: readonly number[], b: readonly number[]): number {
  const at = a.findIndex((part, i) => part !== b[i]);
  return at === -1 ? 0 : (a[at] ?? 0) - (b[at] ?? 0);
}

// The OpenCode releases the adapter supports. Its hooks are the ones spikes #5–#8 measured on 2.5.1,
// several of them experimental, and a host change there would not fail to compile: a payload that
// no longer parses is dropped, and OMH's guards stop holding without a word. So outside the range
// the load fails, and OpenCode shows the user why. The range widens once `bun run host-check` passes
// on the new release (docs/how-to/check-an-opencode-release.md).

/** The first release measured, and the first that is not. `engines.opencode` states the same. */
const FROM = [2, 5, 1] as const;
const BELOW = [2, 7, 0] as const;

export const SUPPORTED_HOSTS = `>=${FROM.join(".")} <${BELOW.join(".")}`;

const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)(-.+)?$/;

/** Why OMH will not load on a host that reports `version`, or `undefined` when it will. */
export function hostRefusal(version: string): string | undefined {
  if (supported(version)) return undefined;
  return `OMH did not load: it supports OpenCode ${SUPPORTED_HOSTS}, and this is OpenCode ${version}. Sessions run without OMH.`;
}

/** Whether `version` is `release` or a later one. A pre-release comes before its release. */
export function atLeast(version: string, release: readonly number[]): boolean {
  const parsed = parse(version);
  if (!parsed) return false;
  const from = compare(parsed.parts, release);
  return from > 0 || (from === 0 && parsed.pre === undefined);
}

/** A pre-release of the first release came before it, and one of the next minor is that minor's. */
function supported(version: string): boolean {
  const parsed = parse(version);
  return parsed !== undefined && atLeast(version, FROM) && compare(parsed.parts, BELOW) < 0;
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

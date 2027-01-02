# Check OMH against an OpenCode release

This guide runs the host check: one command that loads the adapter into a real OpenCode and checks each [host behaviour that OMH relies on](../reference/host-facts.md). Run it after a change to `packages/opencode2`, and before you widen the range of releases that OMH is tested on.

`bun run check` can't do this job. Its tests use stand-ins for OpenCode, so they prove the adapter against what was measured before, and not against the host as it is now. A change in a hook can still compile, above all in the experimental one for a stop. A payload that stops parsing is dropped, and a guard stops holding without a word.

You need Bun, this repo with `bun install` run, and the OpenCode binary to check. The check needs no model, no network and no login: a stub model answers on a local port, and OpenCode, its terminal UI included, runs under a temp directory with its own home and config, so your own sessions and settings are untouched.

## When CI fails

CI runs the check too (`.github/workflows/host-check.yml`), on the oldest release OMH supports, the last one of each minor after it, and npm's `latest`: on each PR that changes `packages/opencode2`, and every day.

**A daily run that fails on `latest` means that new users can't use OMH, or that a guard doesn't hold for them**, so it comes before other work. If only the check that OMH was tested on the release fails, a new minor is out: OMH loads there, and tells its users that it is untested until you [widen the range](#3-widen-the-supported-range) and release. The files of a run are gone with the runner, so run the check on that release yourself, then [read the failure](#2-read-a-failure). The runner is Linux, and some failures show only there: if the check passes on your Mac, run it in a container, as step 1 shows.

GitHub stops a daily run after 60 days with no activity in the repo.

## 1. Run it

```sh
bun run host-check
```

It runs the `opencode` on your `PATH`. To check another binary, such as a new release you unpacked, pass its path:

```sh
bun run host-check /path/to/opencode
```

To run it on Linux, as CI does, use a container. This checks your last commit on npm's `latest`; for another release, change the version:

```sh
git archive HEAD | docker run --rm -i -e SHELL=/bin/bash "oven/bun:$(bun --version)" bash -ec '
  mkdir /omh && cd /omh && tar -x
  apt-get update && apt-get install -y git procps
  bun install --frozen-lockfile
  bun add -g --trust @opencode/cli@latest
  bun run host-check'
```

To see what is coming, install `@opencode/cli@dev` in a temporary folder and pass its path. The checks of the plugin entry and of the tested range always fail there, since a dev build has no release number. A dev build also turns on features that a release ships switched off, such as full Code Mode, so a failure there may never reach a release. To tell, run the check again on a script that sets `OPENCODE_FLAGS` to each such feature with a `-` before it, as in `-full_codemode`, and then runs the dev build.

It takes about a minute and prints one line per check, then a line saying all of them passed. A release outside the range in `packages/opencode2/src/version.ts` gets one more line: OMH loads there untested, or refuses to load. The checks run anyway, so you can tell whether the range may widen: the one that OMH was tested on the release fails until you widen it.

## 2. Read a failure

A failed check prints `FAIL`, the check's name and what it found. The name says which `HostPort` methods it proves, if any, as in `onIdle: the user's interrupt aborts a stop's signal`, and a number at its end is the issue behind it. Look for the behaviour in [Host facts](../reference/host-facts.md), and correct that page too if the host has changed.

The command exits 1 and keeps the run's directory, whose path it prints last:

| File          | Holds                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `probe.jsonl` | one line for each port call the probe module saw, with the payload as core received it                             |
| `debug.log`   | the adapter's debug log, as `OMH_DEBUG=1` writes it. An `invalid` line names a host payload that failed its schema |
| `server.log`  | OpenCode's own log                                                                                                 |
| `project/`    | the git repo that most sessions ran in. A check with a project of its own has a folder beside it                   |
| `plugin/`     | the probe plugin, built as OMH's package is                                                                        |
| `release/`    | the repo whose tag holds the built package                                                                         |
| `installed/`  | the project that installs that tag                                                                                 |

**When OMH's map lacks a tool**, the release offers one that OMH doesn't know. Read what it does, then name it in `packages/opencode2/src/vocabulary.ts`. A tool that gets work done where no gate looks, such as in another session or at a later time, needs a kind that `packages/core/src/conductor.ts` refuses.

**When a script can also ask for something**, the release lets one make a request that OMH doesn't know. If it can get work done where no gate looks, gate it in `requestKind` in `vocabulary.ts`. If not, add it to `LET_THROUGH` in `host-check/checks/scripts.ts`.

**When OMH's own run differs from the shell tool's**, the release builds [a command's environment](../reference/host-facts.md#a-shell-commands-environment) in another way. If only the check without a session environment fails, the release sets another variable on every command: add it to `packages/opencode2/src/shell-env.ts` for the releases that set it. If the check with one fails, the shell tool now sets a variable after the `shell` `create.before` hook, or the hook's input changed: read what the release's shell tool does before you change `shell-env.ts`. Either way a check then exits and prints the same in both runs.

The last check fails on any `invalid` or `error` line in the debug log, even when every other check passed: a payload that no check reads can still drift. It passes over one, the `error` line of the command `probe-fails`, which a check makes fail on purpose.

## 3. Widen the supported range

Once every other check passes on a new release:

1. Read its release notes for what no check can see: a changed default, or a limit that the host kept and OMH leaned on. A release that lets subagents start subagents, or that gives scripts the shell or OpenCode's own API, can pass every check, and `tsc` too. For each change, ask what a Scout can do with it too. Look at the new `experimental` settings as well, since a project's config can turn one on.
2. In `packages/opencode2/src/version.ts`, move `BELOW` past the release's minor.
3. Set `engines.opencode` in `packages/opencode2/package.json` to the same range. A test keeps the two in step. Name the release in the README and in [the tutorial](../tutorials/first-quest.md) too, which no test covers.
4. Pin `@opencode/plugin` and `@opencode/client` in the same file to the release, and run `bun install`. `tsc` then reports any type the release changed.
5. In `.github/workflows/host-check.yml`, add the last release of the minor before to the matrix, since `latest` has moved past it.
6. Run `bun run check`, the host check on the oldest release still in the range, then [the smoke test](smoke-test.md) for what only a person can see in the TUI.

## Add a check

When a feature starts to rely on a host behaviour no check covers, add one to the file for it in `packages/opencode2/host-check/checks/`. The probe plugin in `host-check/plugin/index.ts` acts on the `check:<name>` marker in a session's prompt, and writes what each port call saw. A check prompts a new session with its marker and the stub model's replies, then reads the probe's rows and the model's requests. A reply serves only requests that carry the marker, so a session another check left running cannot take it. Name the check for the port methods it proves.

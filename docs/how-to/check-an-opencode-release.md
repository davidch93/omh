# Check OMH against an OpenCode release

This guide runs the host check: one command that loads the adapter into a real OpenCode and checks each host behaviour OMH relies on. Run it after a change to `packages/opencode2`, and before you widen the range of releases the adapter accepts.

CI runs it too (`.github/workflows/host-check.yml`), on the oldest release OMH supports and on npm's `latest`: on each PR that changes `packages/opencode2`, and every day. **A daily run that fails on `latest` means that new users can't use OMH, or that a guard doesn't hold for them**, so it comes before other work. Its run's files are gone with the runner, so run the check on that release yourself, then read the failure in step 2. The runner is Linux, and some failures show only there: if it passes on your Mac, run it in a Linux container, as step 1 shows. GitHub stops a daily run after 60 days with no activity in the repo.

`bun run check` cannot do this job. Its tests use the fake host and a stub of the plugin context, so they prove the adapter against what the spikes measured, not against the host as it is now. Several hooks OMH needs are experimental, and a change there still compiles. A payload that stops parsing is dropped, and a guard stops holding without a word.

You need Bun, this repo with `bun install` run, and the OpenCode binary to check. The check needs no model, no network and no login: a stub model answers on a local port, and OpenCode, its terminal UI included, runs under a temp directory with its own home and config, so your own sessions and settings are untouched.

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

To see what is coming, install `@opencode/cli@dev` in a temporary folder and pass its path. The plugin entry's check always fails there, since a dev build has no release number in the range. A dev build also turns on features that a release ships switched off, such as full Code Mode, so a failure there may never reach a release. To tell, run the check again on a script that sets `OPENCODE_FLAGS` to each such feature with a `-` before it, as in `-full_codemode`, and then runs the dev build.

It takes about a minute and prints one line per check, then a line saying all of them passed. A release outside the range in `packages/opencode2/src/version.ts` gets one more line: OMH would refuse to load on it, but the checks run anyway, so you can tell whether the range may widen.

## 2. Read a failure

A failed check prints `FAIL`, the check's name and what it found. The name says which `HostPort` methods it proves, if any, and which spike or issue is behind it, such as `onIdle: the user's interrupt aborts a stop's signal (#6)`. For a spike, #5 to #8, the note in `docs/explanation/spikes/` says what the adapter expects there.

The command exits 1 and keeps the run's directory, whose path it prints last:

| File          | Holds                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `probe.jsonl` | one line for each port call the probe module saw, with the payload as core received it                             |
| `debug.log`   | the adapter's debug log, as `OMH_DEBUG=1` writes it. An `invalid` line names a host payload that failed its schema |
| `server.log`  | OpenCode's own log                                                                                                 |
| `project/`    | the git repo that most sessions ran in. A check with a project of its own has a folder beside it                   |
| `release/`    | the repo whose tag holds the built package                                                                         |
| `installed/`  | the project that installs that tag                                                                                 |

**When OMH's map lacks a tool**, the release offers one that OMH doesn't know. Read what it does, then name it in `packages/opencode2/src/vocabulary.ts`. A tool that gets work done where no gate looks, such as in another session or at a later time, needs a kind that `packages/core/src/conductor.ts` refuses.

**When OMH's own run differs from the shell tool's**, the release builds a command's environment in another way (`docs/explanation/spikes/tool-hooks.md`, section 3). If only the check without a session environment fails, the release sets another variable on every command: add it to `packages/opencode2/src/shell-env.ts` for the releases that set it. If the check with one fails, the shell tool now sets a variable after the `shell` `create.before` hook, or the hook's input changed: read what the release's shell tool does before you change `shell-env.ts`. Either way a check then exits and prints the same in both runs.

The last check fails on any `invalid` or `error` line in the debug log, even when every other check passed: a payload that no check reads can still drift. It passes over one, the `error` line of the command `probe-fails`, which a check makes fail on purpose.

## 3. Widen the supported range

Once the check passes on a new release:

1. Read its release notes for what no check can see: a changed default, or a limit that the host kept and OMH leaned on. 2.6.0 let subagents start subagents, gave scripts the shell and turned on two tools that reach other sessions, and the checks of the day passed all the same. For each, ask what a Scout can do with it too. Look at the new `experimental` settings as well, since a project's config can turn one on: 2.6.0 already had full Code Mode, which opens scripts to a Scout, behind `experimental.full_codemode`.
2. In `packages/opencode2/src/version.ts`, move `BELOW` past the release's minor.
3. Set `engines.opencode` in `packages/opencode2/package.json` to the same range. A test keeps the two in step.
4. Pin `@opencode/plugin` and `@opencode/client` in the same file to the release, and run `bun install`. `tsc` then reports any type the release changed.
5. Run `bun run check`, the host check on the oldest release still in the range, then [the smoke test](smoke-test.md) for what only a person can see in the TUI.

## Add a check

When a feature starts to rely on a host behaviour no check covers, add one to the file for it in `packages/opencode2/host-check/checks/`. The probe plugin in `host-check/plugin/index.ts` acts on the `check:<name>` marker in a session's prompt, and writes what each port call saw. A check prompts a new session with its marker and the stub model's replies, then reads the probe's rows and the model's requests. A reply serves only requests that carry the marker, so a session another check left running cannot take it. Name the check for the port methods it proves.

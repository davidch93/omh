<!-- logo: rebrand pending -->

# OMH

OMH is an OpenCode 2 plugin that takes a coding agent's work through one graph, declared in code. One agent, the Conductor, does the work its own way, and can send read-only Scouts to look things up. Each time it stops with changes, OMH makes sure your project's check passed on exactly those files. If the check fails, the work goes back with the failure. If it keeps failing, OMH asks you.

```mermaid
flowchart LR
  prompt(["your prompt"]) --> build["build · the Conductor"]
  build -->|"stops with changes"| verify{{"verify · your check"}}
  verify -->|"fails · at most 3 rounds"| build
  verify -->|"still fails"| ask(["OMH asks you"])
  ask -->|"keep fixing"| build
  verify -->|passes| ready(["ready · you ask for a push"])
  ready -->|pushed| done(["done"])
```

## What it guarantees

**A `git push` by the Conductor goes out only if your project's check passed on that commit, or you said yes.**

That is one check: any other that your `AGENTS.md` asks for is up to the agent. OMH reads the agent's commands, so it can't see a push inside a script.

**What it doesn't claim:** better or faster work. In a pilot of four tasks, OMH took about as long as OpenCode alone and wasn't shown to do better work. The guarantee is only as good as your check.

## Install

You need git and OpenCode 2.5.1 or a later 2.5 release: `opencode --version` says which you have. Homebrew's `opencode-v2` installs it as `opencode`, and npm's `@opencode/cli` as both `opencode` and `opencode2`.

1. **Add the plugin** to your global OpenCode config:

   ```sh
   opencode plugin add "github:davidch93/omh#v0.1.0"
   ```

2. **Name your project's check** in its `AGENTS.md`: one command that runs what your CI runs. Without this section OMH guesses from the file's text, and the guess can be wrong.

   ````md
   ## Checks

   ```sh
   npm run check
   ```
   ````

3. **Pick the Conductor** in OpenCode's agent picker, or set `"default_agent": "conductor"` in the config. OMH gates no other agent.

After the first task, the line `OMH ✓ <command> passed` shows which check OMH took. To upgrade, change the version in the config's `plugins` entry.

## Docs

- [Configuration](docs/reference/configuration.md): every option, how OMH finds and runs the check, and the known limits
- [Files](docs/reference/files.md): what OMH writes in your repo's git directory
- [Architecture](docs/explanation/architecture.md): how it works, and why
- [All docs](docs/README.md) and the [changelog](CHANGELOG.md). To work on OMH, start from [`AGENTS.md`](AGENTS.md).

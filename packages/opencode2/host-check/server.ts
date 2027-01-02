// A private OpenCode server for the host check: its own HOME and XDG directories under a temp root,
// one git project whose config names the stub model and the probe plugin, and a client for it.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCode } from "@opencode/client/promise";
import { z } from "zod";
import { bundle } from "../scripts/pack";
import { jsonLines, wholeLines } from "./lines";
import { type Model, startModel } from "./model";
import { PROBE, promptOf, type Row } from "./probe";

type Client = ReturnType<typeof OpenCode.make>;

export interface Env {
  /** What `opencode --version` printed. */
  version: string;
  /** Holds every file of the run: the project, the probe's rows, the debug and server logs. */
  root: string;
  project: string;
  /** The adapter's debug log, as `OMH_DEBUG=1` writes it. */
  debugLog: string;
  /** The arguments of each run of `gh` so far: a stand-in for it on the server's `PATH` logs them. */
  ghRuns(): string[];
  /** `SHELL`, which the server inherits: the host's shell tool runs it, and the adapter reads it. */
  shell: string | undefined;
  model: Model;
  client: Client;
  /** Every row the probe has written so far, oldest first. */
  rows(): Row[];
  /**
   * A new session, running `agent` or the default one, in the project or in `directory`, under
   * `permissions` of its own, if any.
   */
  session(agent?: string, directory?: string, permissions?: readonly Rule[]): Promise<string>;
  /** A second project, with the same model and probe, under `rules`. Resolves to its directory. */
  projectUnder(name: string, rules: readonly Rule[], setup?: ProjectSetup): string;
  /**
   * Runs `opencode run` against the server, in the project or in `directory`, on `agent` or the
   * default one, and kills one still running after `timeoutMs`.
   */
  runCli(
    message: string,
    timeoutMs: number,
    on?: { agent?: string; directory?: string }
  ): Promise<CliRun>;
  /** Runs `opencode plugin update` against the server, in `directory`. Resolves to what it printed. */
  updatePlugins(directory: string): Promise<string>;
  /**
   * The rules on `build` in `directory`, as a server of its own reads them for a user whose home is
   * `home` and whose environment has `vars`.
   */
  buildRules(home: string, directory: string, vars: Record<string, string>): Promise<Rule[]>;
  /**
   * Opens OpenCode's TUI in a terminal of its own, until it is disposed of: in the project or in
   * `directory`, on `session` or on a new one. It is 120 columns wide, where OpenCode hides the sidebar,
   * unless `columns` says otherwise.
   */
  openTui(on: { session?: string; directory?: string; columns?: number }): Tui;
  /** Resolves to the first row since `since` that `match` accepts, or throws after `timeoutMs`. */
  waitFor(match: (row: Row) => boolean, since: number, timeoutMs?: number): Promise<Row>;
  stop(): Promise<void>;
}

/** A permission rule, as a user writes it in `opencode.json`. */
export interface Rule {
  action: string;
  resource: string;
  effect: "allow" | "ask" | "deny";
}

export interface ProjectSetup {
  /** The host's `experimental` settings. */
  experimental?: Readonly<Record<string, boolean>>;
  /** OMH's options, for its own features in place of the probe. */
  features?: Readonly<Record<string, unknown>> | undefined;
  /** With `features`: the release that OMH says it wasn't tested on, whichever one runs. */
  untested?: string;
  /** The config's `default_agent`. */
  defaultAgent?: string;
  /** The config has a subagent of the project's own, `PROBE.projectAgent`. */
  ownAgent?: boolean;
  /** With `false`, the project is a folder in no git repo. */
  git?: boolean;
}

/** The hardest case for OMH's own rules, which must hold over the project's (invariant 1). */
export const ALLOW_ALL: readonly Rule[] = [{ action: "*", resource: "*", effect: "allow" }];

export interface CliRun {
  exitCode: number;
  /** Whether it was still running after the timeout. */
  killed: boolean;
  stderr: string;
}

export interface Tui extends AsyncDisposable {
  /** Whether the TUI has drawn `text`, on one line and in one style, since it opened. */
  drew(text: string): boolean;
}

/** What `opencode debug agents` prints, as far as a check reads it. */
const AgentsSchema = z.array(
  z.object({
    id: z.string(),
    permissions: z.array(
      z.object({
        action: z.string(),
        resource: z.string(),
        effect: z.enum(["allow", "ask", "deny"]),
      })
    ),
  })
);

/** What each request to the stub model costs, in dollars. */
export const REQUEST_USD = 0.02;

const PASSWORD = "host-check";
const STARTUP_MS = 30_000;

/** What the probe plugin gets in every project: its folder, and the options that say where it writes. */
interface Probe {
  plugin: string;
  options: { out: string; debug: string };
}

export async function startEnv(opencode: string): Promise<Env> {
  const version = Bun.spawnSync([opencode, "--version"]).stdout.toString().trim();
  // Resolved, since `opencode run` names its real working directory: under macOS's linked temp dir
  // the server would load the project a second time, with a second copy of the plugin.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omh-host-check-")));
  const dir = (name: string) => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const project = dir("project");
  const config = dir("config");
  writeFileSync(join(config, "opencode.json"), JSON.stringify({ agents: own(PROBE.userAgent) }));
  const out = join(root, "probe.jsonl");
  const debugLog = join(root, "debug.log");
  const ghLog = join(root, "gh.log");
  writeFileSync(ghLog, "");
  const bin = dir("bin");
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$@" >> '${ghLog}'\n`, { mode: 0o755 });
  writeFileSync(out, "");
  const model = startModel();
  let server: Bun.Subprocess<"ignore", "pipe", Bun.BunFile> | undefined;
  const stop = async () => {
    server?.kill();
    await server?.exited;
    model.stop();
  };

  try {
    const plugin = dir("plugin/node_modules/omh-host-check");
    await buildPlugin(plugin);
    const probe = { plugin, options: { out, debug: debugLog } };
    initProject(project, model.url, probe, ALLOW_ALL);
    const isolated = {
      ...inherited(),
      PATH: `${bin}:${process.env.PATH}`,
      HOME: dir("home"),
      XDG_DATA_HOME: dir("xdg-data"),
      XDG_STATE_HOME: dir("xdg-state"),
      XDG_CACHE_HOME: dir("xdg-cache"),
      OPENCODE_CONFIG_DIR: config,
    };
    server = Bun.spawn([opencode, "serve", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: project,
      env: { ...isolated, OPENCODE_SERVER_PASSWORD: PASSWORD },
      stdout: "pipe",
      stderr: Bun.file(join(root, "server.log")),
    });
    const url = await firstMatch(server.stdout, /(http:\/\/127\.0\.0\.1:\d+)/);
    // Read to the end, so a release that logs to stdout cannot fill the pipe and stall the server.
    void server.stdout.pipeTo(new WritableStream()).catch(() => {});
    const client = OpenCode.make({
      baseUrl: url,
      headers: { authorization: `Basic ${btoa(`opencode:${PASSWORD}`)}` },
    });
    const rows = (): Row[] => jsonLines<Row>(readFileSync(out, "utf8"));
    const ghRuns = () => wholeLines(readFileSync(ghLog, "utf8"));
    const waitFor = async (match: (row: Row) => boolean, since: number, timeoutMs = 20_000) => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        const row = rows().find((r) => r.t >= since && match(r));
        if (row) return row;
        if (Date.now() > deadline) throw new Error("timed out waiting for the probe");
        await Bun.sleep(50);
      }
    };
    // A location, and its plugins, load on first use.
    await client.plugin.list({ location: { directory: project } }).catch(() => {});
    await waitFor((row) => row.event === "ready", 0, STARTUP_MS).catch(() => {
      throw new Error("the probe plugin never registered");
    });
    const session: Env["session"] = async (agent, directory = project, permissions) => {
      const location = { directory };
      const own = { ...(agent ? { agent } : {}), ...(permissions ? { permissions } : {}) };
      return (await client.session.create({ location, ...own })).id;
    };
    const projectUnder: Env["projectUnder"] = (name, rules, setup) => {
      const directory = dir(name);
      initProject(directory, model.url, probe, rules, setup);
      return directory;
    };
    const runCli: Env["runCli"] = async (
      message,
      timeoutMs,
      { agent, directory = project } = {}
    ) => {
      const on = agent ? ["--agent", agent] : [];
      const run = Bun.spawn([opencode, "run", "--server", url, ...on, message], {
        cwd: directory,
        env: { ...isolated, PWD: directory, OPENCODE_PASSWORD: PASSWORD },
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
      });
      let killed = false;
      const timer = setTimeout(() => {
        killed = true;
        run.kill();
      }, timeoutMs);
      const [exitCode, stderr] = await Promise.all([run.exited, new Response(run.stderr).text()]);
      clearTimeout(timer);
      return { exitCode, killed, stderr };
    };
    const updatePlugins: Env["updatePlugins"] = async (directory) => {
      const update = Bun.spawn([opencode, "plugin", "update", "--server", url], {
        cwd: directory,
        env: { ...isolated, PWD: directory, OPENCODE_PASSWORD: PASSWORD },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 20_000,
      });
      const { stdout, stderr } = update;
      const printed = await Promise.all([stdout, stderr].map((from) => new Response(from).text()));
      return printed.join("").trim();
    };
    const buildRules: Env["buildRules"] = async (home, directory, vars) => {
      const xdg = ["CONFIG", "DATA", "STATE", "CACHE"].map((name) => [
        `XDG_${name}_HOME`,
        undefined,
      ]);
      const listed = Bun.spawn([opencode, "debug", "agents", "--standalone"], {
        cwd: directory,
        env: { ...inherited(), ...Object.fromEntries(xdg), HOME: home, PWD: directory, ...vars },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "ignore",
        timeout: 20_000,
      });
      const agents = AgentsSchema.parse(await new Response(listed.stdout).json());
      return agents.find(({ id }) => id === "build")?.permissions ?? [];
    };
    const openTui: Env["openTui"] = ({ session, directory = project, columns = 120 }) => {
      const on = session ? ["--session", session] : [];
      const decoder = new TextDecoder();
      let drawn = "";
      const terminal = new Bun.Terminal({
        cols: columns,
        rows: 40,
        data: (_, chunk) => {
          drawn += decoder.decode(chunk, { stream: true });
        },
      });
      const tui = Bun.spawn([opencode, "--server", url, ...on], {
        cwd: directory,
        env: { ...isolated, PWD: directory, OPENCODE_PASSWORD: PASSWORD, TERM: "xterm-256color" },
        terminal,
      });
      return {
        drew: (text) => drawn.includes(text),
        [Symbol.asyncDispose]: async () => {
          tui.kill();
          await tui.exited;
          terminal.close();
        },
      };
    };
    const shell = process.env.SHELL;
    const files = { version, root, project, debugLog, shell };
    const drive = {
      session,
      projectUnder,
      runCli,
      updatePlugins,
      buildRules,
      openTui,
      waitFor,
      stop,
    };
    return { ...files, model, client, rows, ghRuns, ...drive };
  } catch (error) {
    await stop();
    const why = error instanceof Error ? error.message : String(error);
    throw new Error(`${why}. The run's files are in ${root}`);
  }
}

/** A subagent as a user writes one in a config's `agents`. */
const own = (id: string) => ({
  [id]: { mode: "subagent", description: "Does a part of the work.", system: promptOf(id) },
});

/**
 * Builds the probe plugin as `bun run pack` builds OMH, into a folder below a `node_modules`, as an
 * installed package is: OpenCode's TUI hands out what OMH draws with only there.
 */
async function buildPlugin(out: string): Promise<void> {
  const source = join(import.meta.dir, "plugin");
  await bundle([join(source, "index.ts"), join(source, "tui.ts")], out);
  const exports = { ".": "./index.js", "./tui": "./tui.js" };
  const manifest = { name: "omh-host-check", version: "1.0.0", type: "module", exports };
  writeFileSync(join(out, "package.json"), JSON.stringify(manifest));
}

/** A git repo with one commit, unless `setup` says otherwise, whose config every agent reads. */
function initProject(
  project: string,
  modelUrl: string,
  probe: Probe,
  permissions: readonly Rule[],
  {
    experimental = {},
    features,
    untested,
    defaultAgent,
    ownAgent,
    git: repo = true,
  }: ProjectSetup = {}
) {
  const limits = {
    capabilities: { tools: true },
    limit: { context: 200_000, output: 32_000 },
    // Dollars for a million tokens. The stub counts 10 in and 5 out, so a request costs `REQUEST_USD`.
    cost: [{ input: 1_000, output: 2_000, cache: { read: 0, write: 0 } }],
  };
  const variants = [{ id: PROBE.level, body: { effort: PROBE.level } }];
  const config = {
    model: "probe/probe-model",
    ...(defaultAgent ? { default_agent: defaultAgent } : {}),
    providers: {
      probe: {
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL: modelUrl, apiKey: "probe" },
        models: { "probe-model": limits, [PROBE.otherModel]: { ...limits, variants } },
      },
    },
    agents: {
      explore: { model: `probe/${PROBE.otherModel}` },
      ...(ownAgent ? own(PROBE.projectAgent) : {}),
    },
    permissions,
    experimental,
    plugins: [
      { package: `file://${probe.plugin}`, options: { ...probe.options, features, untested } },
    ],
  };
  writeFileSync(join(project, "opencode.json"), JSON.stringify(config, null, 2));
  writeFileSync(join(project, "README.md"), "host check project\n");
  if (repo) initRepo(project);
}

/** Makes `dir` a git repo, with an identity of its own and one commit of what it holds. */
export function initRepo(dir: string): void {
  git(dir, "init", "-q");
  git(dir, "config", "user.name", "probe");
  git(dir, "config", "user.email", "probe@example.invalid");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
}

/** Resolves to what git printed. */
export function git(dir: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: dir, env: inherited() });
  if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr}`);
  return result.stdout.toString().trim();
}

/**
 * The environment without git's variables or OpenCode's. A git hook's `GIT_DIR` would turn the
 * project's git, and the plugin's, onto the repo the check runs from. The user's
 * `OPENCODE_CONFIG_CONTENT` or `OPENCODE_DB`, or an OpenCode session's when an agent runs the
 * check, would reach the private server.
 */
function inherited(): Record<string, string | undefined> {
  const own = (key: string) => key.startsWith("GIT_") || key.startsWith("OPENCODE_");
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !own(key)));
}

/** The first capture of `pattern` in what `stream` prints, within `STARTUP_MS`. */
async function firstMatch(stream: ReadableStream<Uint8Array>, pattern: RegExp): Promise<string> {
  const reader = stream.getReader();
  const timer = setTimeout(() => reader.cancel(), STARTUP_MS);
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      text += decoder.decode(chunk.value);
      const match = pattern.exec(text)?.[1];
      if (match) return match;
    }
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
  throw new Error(`opencode serve printed no URL: ${text}`);
}

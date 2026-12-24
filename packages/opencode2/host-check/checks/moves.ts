// A session that moves to another folder.
import { join } from "node:path";
import { type Check, expect } from "../check";
import { inactive, lastReport, promptConductor, stopOf, untilRead } from "../drive";
import type { Row } from "../probe";
import { checks } from "../projects";
import { adds, shell } from "../replies";
import { callOf, only, outputOf } from "../seen";
import { ALLOW_ALL, git } from "../server";

export const MOVES: readonly Check[] = [
  {
    name: "onUserPrompt, onToolBefore, onToolAfter, onIdle, onUsage: a session that moves into a worktree of the project is served by the instance there alone, and after a move back by the first one (#128)",
    run: async (env) => {
      const worktree = join(env.root, "moved");
      git(env.project, "worktree", "add", "-q", "--detach", worktree);
      const marker = "check:move";
      const session = await env.session();
      for (const directory of [env.project, worktree, env.project]) {
        await env.client.session.move({ sessionID: session, directory });
        const since = Date.now();
        env.model.script({ when: marker, ...shell("pwd") }, { when: marker, text: "done" });
        await env.client.session.prompt({ sessionID: session, text: marker });
        await stopOf(env, session, since);
        await inactive(env, session);
        await lastReport(env, marker, session, since);
        // A run's end is told to every instance, so it says nothing of who serves the session.
        const seen = env
          .rows()
          .filter((r) => r.session === session && r.t >= since && r.event !== "runEnd");
        const events = seen.filter((r) => r.event !== "usage").map((r) => r.event);
        const once = "prompt, toolBefore, toolAfter, idle";
        expect(events.join(", ") === once, `in ${directory} the probe saw ${events.join(", ")}`);
        const others = seen.filter((r) => r.instance !== directory);
        expect(
          others.length === 0,
          `in ${directory} the instance of ${others[0]?.instance} saw ${others.map((r) => r.event).join(", ")}`
        );
        const after = only(env, "toolAfter", session, since);
        expect(callOf(after).cwd === directory, `the call's folder is ${callOf(after).cwd}`);
        const ran = outputOf(after.result).trim();
        expect(ran === directory, `in ${directory} the command ran in ${ran}`);
      }
    },
  },
  {
    // OMH in each folder writes the same quest, so the first must be done with it by the move.
    name: "onIdle, exec: a session moved while OMH runs the check at its stop goes once the check has ended (#128)",
    run: async (env) => {
      const directory = env.projectUnder("check-move", ALLOW_ALL, checks("sleep 2"));
      const worktree = join(env.root, "check-moved");
      git(directory, "worktree", "add", "-q", "--detach", worktree);
      const marker = "check:move-at-stop";
      const { session, since } = await promptConductor(env, marker, directory, adds("moved"));
      // OMH's run asks for the host's permission right before it starts.
      const asks = (r: Row) => (r.asked as { action?: string } | undefined)?.action === "shell";
      await env.waitFor((r) => r.session === session && asks(r), since);
      await env.client.session.move({ sessionID: session, directory: worktree });
      const folder = async () =>
        (await env.client.session.get({ sessionID: session })).location.directory;
      const during = await folder();
      expect(during === directory, `while the check ran, the session was in ${during}`);
      await untilRead(env, marker, "sleep 2 passed on");
      await inactive(env, session);
      const after = await folder();
      expect(after === worktree, `after the check, the session was in ${after}`);
    },
  },
];

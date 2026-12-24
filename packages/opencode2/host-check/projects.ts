// The projects and the files that the checks run in.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ALLOW_ALL, type Env, type ProjectSetup, type Rule } from "./server";

export function folder(env: Env, name: string): string {
  const path = join(env.root, name);
  mkdirSync(path);
  return path;
}

/** Files outside every project: one beside them, and one in the user's `~/.ssh`, with one above that. */
export function outsideFiles(env: Env): { above: string; key: string } {
  const above = join(env.root, "probe-above.txt");
  const key = join(env.root, "home/.ssh/id_probe");
  mkdirSync(join(env.root, "home/.ssh"), { recursive: true });
  writeFileSync(above, "probe text outside\n");
  writeFileSync(key, "probe-key\n");
  writeFileSync(join(env.root, "home/id_above"), "probe-key\n");
  return { above, key };
}

export const outsideIs = (effect: Rule["effect"]): Rule => ({
  action: "external_directory",
  resource: "*",
  effect,
});

/** What a check of OMH's own run leaves, outside the tree that OMH hashes. */
export const TOUCHED = ".git/omh-check-ran";

export const TOUCH = `touch ${TOUCHED}`;

/** A project whose shell rules say `effect` of a `touch`, and `rest` of any other line. */
export const touches = (effect: Rule["effect"], rest: Rule["effect"] = "allow"): Rule[] => [
  ...ALLOW_ALL,
  { action: "shell", resource: "*", effect: rest },
  { action: "shell", resource: "touch *", effect },
];

/** OMH's own features with `check` as the project's check, and no Critic, which the stub can't play. */
export const checks = (check: string): ProjectSetup => ({
  features: { check, flags: { critic: false } },
});

/** The same, with nothing that names a check. */
export const UNNAMED: ProjectSetup = { features: { flags: { critic: false } } };

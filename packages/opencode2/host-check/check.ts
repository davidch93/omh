// What a check is, and how it fails.
import type { Env } from "./server";

export interface Check {
  name: string;
  run(env: Env): Promise<void>;
}

export function expect(condition: boolean, failure: string): void {
  if (!condition) throw new Error(failure);
}

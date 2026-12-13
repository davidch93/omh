import { z } from "zod";

export const NodeSchema = z.enum(["plan", "build", "verify", "diagnose", "ready", "ask", "done"]);
export type Node = z.infer<typeof NodeSchema>;

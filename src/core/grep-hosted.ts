import { Worker } from "node:worker_threads";
import { DocifyError, type Docify } from "./docify.ts";
import type { DocifyConfig } from "./config.ts";
import type { GrepInput, GrepResult } from "./grep.ts";

export type GrepJob = {
  config: Pick<DocifyConfig, "home" | "embeddingModel" | "embeddingProvider">;
  input: GrepInput;
};
export type GrepReply = { result: GrepResult } | { error: "invalid_input"; message: string; field?: string } | { error: "unavailable" };

const MAX_ACTIVE = 2;
const DEADLINE_MS = 5000;
let active = 0;

// Each job owns its SQLite connection and worker. No backlog: slow tenants can't
// queue arbitrarily many scans. Hold the slot until exit, including on timeout.
export async function grepHosted(docify: Docify, input: GrepInput, deadlineMs = DEADLINE_MS): Promise<GrepResult> {
  if (active >= MAX_ACTIVE) throw new DocifyError("busy", "Prepared snapshot scans are busy; try again shortly");
  const { home, embeddingModel, embeddingProvider } = docify.config;
  const job: GrepJob = { config: { home, embeddingModel, embeddingProvider }, input };
  const unavailable = () => new DocifyError("unavailable", "Prepared snapshot scan failed");
  const expires = performance.now() + Math.min(deadlineMs, DEADLINE_MS);
  // Resolve against this installed module, never the server's current directory.
  let worker: Worker;
  try { worker = new Worker(new URL("./grep-worker.ts", import.meta.url), { workerData: job }); }
  catch { throw unavailable(); }
  active++;
  return new Promise<GrepResult>((resolve, reject) => {
    let reply: GrepReply | undefined;
    const timeout = () => new DocifyError("grep_timeout", "Prepared snapshot scan timed out; narrow the scope and try again");
    const timer = setTimeout(() => {
      // A native read may take time to unwind. Fail the request now, but do not
      // admit a replacement until this worker really has exited.
      reject(timeout());
      void worker.terminate();
    }, Math.max(0, expires - performance.now()));
    worker.once("message", (message: GrepReply) => { reply = message; });
    worker.once("error", () => { reject(unavailable()); });
    worker.once("exit", (code) => {
      active--;
      clearTimeout(timer);
      if (performance.now() >= expires) reject(timeout());
      else if (code !== 0 || !reply) reject(unavailable());
      else if ("result" in reply) resolve(reply.result);
      else if (reply.error === "invalid_input") reject(new DocifyError("invalid_input", reply.message, reply.field));
      else reject(unavailable());
    });
  });
}

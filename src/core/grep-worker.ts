import { parentPort, workerData } from "node:worker_threads";
import { defaultConfig } from "./config.ts";
import { GrepInputError } from "./grep.ts";
import { grepReadOnly } from "./grep-reader.ts";
import type { GrepJob, GrepReply } from "./grep-hosted.ts";
export { openGrepDatabase } from "./grep-reader.ts";

function scan({ config, input }: GrepJob): GrepReply {
  return { result: grepReadOnly({ ...defaultConfig(config.home, {}), ...config }, input) };
}

if (parentPort) {
  let reply: GrepReply;
  try { reply = scan(workerData as GrepJob); }
  catch (e) {
    // Only this error class carries public validation messages; SQLite,
    // filesystem and unexpected exceptions must never cross the hosted boundary.
    if (e instanceof GrepInputError) {
      reply = { error: "invalid_input", message: e.message, field: e.field };
    } else reply = { error: "unavailable" };
  }
  parentPort.postMessage(reply);
}

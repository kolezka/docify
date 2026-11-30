import type { Fetcher } from "./collect.ts";
import { readEntry, writeEntry } from "./crawl-save.ts";

// Wraps a fetcher so every answer worth keeping is saved under the crawl's directory and replayed
// from there on the next run. The wrapper keeps no state between calls: crawl requests overlap.

// Named so a caller can tell a failed save from an error of the wrapped fetcher.
export class SavedEntryWriteError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SavedEntryWriteError";
  }
}

const recorded = (status: number) => (status >= 200 && status <= 399) || status === 404 || status === 410;
// A Response refuses a body for 204, 205 and 304; a replayed 3xx has none by choice, since crawl() reads only its location.
const bodiless = (status: number) => status === 204 || status === 205 || status === 304 || (status >= 300 && status <= 399);

function rebuild(status: number, contentType: string | null, location: string | null, body: Uint8Array): Response {
  const headers: Record<string, string> = {};
  if (contentType !== null) headers["content-type"] = contentType;
  if (location !== null) headers.location = location;
  if (bodiless(status)) return new Response(null, { status, headers });
  headers["content-length"] = String(body.length);
  return new Response(new Uint8Array(body), { status, headers });
}

// Null when the body is larger than the cap; the body is cancelled then.
async function readUpTo(res: Response, cap: number): Promise<Uint8Array | null> {
  if (Number(res.headers.get("content-length") ?? 0) > cap) {
    await res.body?.cancel();
    return null;
  }
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > cap) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return new Uint8Array(Buffer.concat(parts));
}

export function recordingFetcher(home: string, sourceId: string, inner: Fetcher, maxBytesPerPage: number): Fetcher {
  return async (...args) => {
    const [url] = args;
    const saved = readEntry(home, sourceId, url);
    if (saved) return rebuild(saved.status, saved.contentType, saved.location, saved.body);

    const res = await inner(...args);
    if (!recorded(res.status)) return res;

    const contentType = res.headers.get("content-type");
    const location = res.headers.get("location");
    let body: Uint8Array = new Uint8Array();
    if (bodiless(res.status)) {
      await res.body?.cancel();
    } else {
      const read = await readUpTo(res, maxBytesPerPage);
      // crawl() reads the declared length, so this makes it skip the page as too large.
      if (!read) {
        const headers: Record<string, string> = { "content-length": String(maxBytesPerPage + 1) };
        if (contentType !== null) headers["content-type"] = contentType;
        return new Response(null, { status: res.status, headers });
      }
      body = read;
    }
    try {
      writeEntry(home, sourceId, { url, status: res.status, contentType, location, body });
    } catch (err) {
      throw new SavedEntryWriteError(`Saving the answer for ${url} failed: ${(err as Error).message}`, { cause: err });
    }
    return rebuild(res.status, contentType, location, body);
  };
}

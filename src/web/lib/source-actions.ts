import { api, downloadSource, type SourceInfo } from "./api.ts";

// Calls the sidebar menus make. The source page keeps its own handlers (tests read them there).
const path = (id: string) => `/api/sources/${encodeURIComponent(id)}`;
const group = (name: string) => `/api/groups/${encodeURIComponent(name)}`;

export function prepareSource(s: Pick<SourceInfo, "id" | "savedCrawl">, opts: { graphOnly?: boolean } = {}): Promise<unknown> {
  if (opts.graphOnly) return api(`${path(s.id)}/prepare`, { method: "POST", body: { graphOnly: true } });
  // A paused crawl continues from its saved pages; a plain prepare would be refused with crawl_saved.
  if (s.savedCrawl?.status === "ok") return api(`${path(s.id)}/prepare`, { method: "POST", body: { resume: true, graph: true } });
  return api(`${path(s.id)}/prepare`, { method: "POST", body: { graph: true } });
}

export const cancelSource = (id: string) => api(`${path(id)}/cancel`, { method: "POST", body: {} });
// Stops the prepare and keeps the pages crawled so far; offered only where canPause says so.
export const pauseSource = (id: string) => api(`${path(id)}/pause`, { method: "POST", body: {} });
export const removeSource = (id: string) => api(path(id), { method: "DELETE", body: {} });
export const exportSource = (id: string) => downloadSource(id);
export const dequeueSource = (id: string) => api(`/api/queue/${encodeURIComponent(id)}`, { method: "DELETE", body: {} });

// Update group or Retry failed: the server queues the members and runs them one after another.
export const prepareGroup = (name: string, retryFailed: boolean) => api<unknown>(`${group(name)}/prepare`, { method: "POST", body: retryFailed ? { retryFailed: true } : {} });

// Rename and remove change every member in one transaction on the server; no source is removed.
export const renameGroup = (from: string, to: string) => api<{ name: string; sources: string[] }>(`${group(from)}/rename`, { method: "POST", body: { name: to } });
export const removeGroup = (name: string) => api<{ name: string; sources: string[] }>(group(name), { method: "DELETE", body: {} });

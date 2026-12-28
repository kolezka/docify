import type { GroupOverview } from "../../core/group-summary.ts";
import { api } from "./api.ts";

export type { GroupOverview };

const pathFor = (name: string) => `/api/groups/${encodeURIComponent(name)}`;

export function loadGroupOverview(name: string, signal: AbortSignal) {
  return api<GroupOverview>(pathFor(name), { signal });
}

// Leaving a page does not undo a write already sent to the provider. Rejoin it on return.
const pending = new Map<string, Promise<GroupOverview>>();
export const pendingGroupSummary = (name: string) => pending.get(name);

export function generateGroupSummary(name: string, force: boolean) {
  const existing = pending.get(name);
  if (existing) return existing;
  const request = api<GroupOverview>(`${pathFor(name)}/summary`, { method: "POST", body: force ? { force: true } : {} })
    .finally(() => pending.delete(name));
  pending.set(name, request);
  return request;
}

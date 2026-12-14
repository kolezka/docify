import { api } from "./api.ts";
import { canReadQueue, queueUnavailable } from "./queue-poll.ts";
import { session } from "./session.svelte.ts";

export interface QueueView {
  queued: { id: string; group: string; position: number }[];
  running: string | null;
}

// Sources waiting for a group update. Read from GET /api/queue, which only administrators may read and older
// servers do not have: members never ask, and a 403 or 404 sets `supported` false so nothing shows as waiting.
class QueueStore {
  view = $state<QueueView | null>(null);
  supported = $state(true);

  refresh = async (): Promise<void> => {
    if (!canReadQueue(session.admin, this.supported)) return;
    try {
      const v = await api<QueueView>("/api/queue");
      this.view = Array.isArray(v?.queued) ? v : null;
    } catch (err) {
      // A missing or refused route reads as "no queue here"; anything else keeps the last view.
      if (queueUnavailable((err as { code?: string }).code)) {
        this.supported = false;
        this.view = null;
      }
    }
  };

  entry(id: string) {
    return this.view?.queued.find((q) => q.id === id) ?? null;
  }

  // "next in queue" or "3 in queue, after kotlin-core".
  describe(id: string): string | null {
    const list = this.view?.queued ?? [];
    const i = list.findIndex((q) => q.id === id);
    if (i < 0) return null;
    return i === 0 ? "next in queue" : `${i + 1} in queue, after ${list[i - 1]!.id}`;
  }
}

export const queue = new QueueStore();

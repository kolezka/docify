import { api } from "./api.ts";

export interface QueueView {
  queued: { id: string; group: string; position: number }[];
  running: string | null;
}

// Sources waiting for a group update. Read from GET /api/queue, which older servers do not have:
// then `supported` stays false and nothing is shown as waiting.
class QueueStore {
  view = $state<QueueView | null>(null);
  supported = $state(true);

  refresh = async (): Promise<void> => {
    if (!this.supported) return;
    try {
      const v = await api<QueueView>("/api/queue");
      this.view = Array.isArray(v?.queued) ? v : null;
    } catch (err) {
      // A missing route reads as "no queue on this server"; anything else keeps the last view.
      if ((err as { code?: string }).code === "404" || (err as { code?: string }).code === "not_found") {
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

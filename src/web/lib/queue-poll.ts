// When the sidebar reads GET /api/queue. Pure, so it runs under bun test.

// The queue is admin-only: a member gets 403, an older server 404. Both mean "no queue for this page".
export function queueUnavailable(code: string | undefined): boolean {
  return code === "404" || code === "403" || code === "forbidden";
}

export const canReadQueue = (admin: boolean, supported: boolean): boolean => admin && supported;

export interface Timers {
  now: () => number;
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}
const realTimers: Timers = { now: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

// Runs `run` at most once per `gap` ms. A call inside the gap is not dropped: one run follows at its end.
export function throttle(run: () => void, gap: number, timers: Timers = realTimers): { call: () => void; cancel: () => void } {
  let last = -Infinity;
  let pending: unknown = null;
  const fire = () => {
    pending = null;
    last = timers.now();
    run();
  };
  return {
    call() {
      if (pending !== null) return;
      const wait = last + gap - timers.now();
      if (wait <= 0) fire();
      else pending = timers.set(fire, wait);
    },
    cancel() {
      if (pending !== null) timers.clear(pending);
      pending = null;
    },
  };
}

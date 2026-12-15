import { expect, test } from "bun:test";
import { canReadQueue, queueUnavailable, throttle, type Timers } from "../src/web/lib/queue-poll.ts";

function fakeTimers() {
  let t = 0;
  const queue: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  const timers: Timers = {
    now: () => t,
    set: (fn, ms) => {
      const id = next++;
      queue.push({ at: t + ms, fn, id });
      return id;
    },
    clear: (id) => {
      const i = queue.findIndex((q) => q.id === id);
      if (i >= 0) queue.splice(i, 1);
    },
  };
  const advance = (ms: number) => {
    t += ms;
    for (const q of [...queue].sort((a, b) => a.at - b.at)) if (q.at <= t) {
      queue.splice(queue.indexOf(q), 1);
      q.fn();
    }
  };
  return { timers, advance };
}

test("only an administrator reads the queue; 403 and 404 mean it is not available", () => {
  expect(canReadQueue(false, true)).toBe(false);
  expect(canReadQueue(true, false)).toBe(false);
  expect(canReadQueue(true, true)).toBe(true);
  expect(queueUnavailable("forbidden")).toBe(true);
  expect(queueUnavailable("403")).toBe(true);
  expect(queueUnavailable("404")).toBe(true);
  expect(queueUnavailable("500")).toBe(false);
  expect(queueUnavailable(undefined)).toBe(false);
});

test("a burst of source ticks reads the queue once now and once at the end of the gap", () => {
  const { timers, advance } = fakeTimers();
  let runs = 0;
  const t = throttle(() => runs++, 2000, timers);
  t.call();
  expect(runs).toBe(1);
  for (let i = 0; i < 10; i++) {
    advance(100);
    t.call();
  }
  expect(runs).toBe(1);
  advance(1000);
  expect(runs).toBe(2);
  advance(5000);
  expect(runs).toBe(2);
  t.call();
  expect(runs).toBe(3);
  t.call();
  t.cancel();
  advance(5000);
  expect(runs).toBe(3);
});

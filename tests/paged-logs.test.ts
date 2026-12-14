import { expect, test } from 'bun:test';
import { PagedLogs } from '../src/web/lib/paged-logs.ts';
import type { LogEntry } from '../src/core/logs.ts';

const line = (seq: number): LogEntry => ({ seq, ts: '2026-01-01T00:00:00Z', source: 'test', stream: 'system', level: 'info', text: String(seq) });
const page = (lines: LogEntry[], hasOlder: boolean, latest = lines.at(-1)?.seq ?? 0) => ({ lines, cursor: lines.at(-1)?.seq ?? 0, capped: false, hasOlder, latest });

test('full initial page stops; concurrent scrolls share a request and live delivery keeps its cursor', async () => {
  const requests: (number | null)[] = [];
  const next = Promise.withResolvers<unknown>();
  const feed = new PagedLogs(async before => {
    requests.push(before);
    return before === null ? page(Array.from({ length: 1000 }, (_, i) => line(i + 101)), true) : next.promise;
  }, () => {});
  await feed.load();
  expect(requests).toEqual([null]);
  const older = feed.load();
  expect(feed.load()).toBe(older);
  feed.append([line(1101)]);
  next.resolve(page(Array.from({ length: 100 }, (_, i) => line(i + 1)), false));
  await older;
  await feed.load();
  expect(requests).toEqual([null, 101]);
  expect(feed.after).toBe(1101);
  expect(feed.state.lines.map(l => l.seq)).toEqual(Array.from({ length: 1101 }, (_, i) => i + 1));
  feed.dispose();
});

test('a filtered history page subscribes live from the newest line of the whole buffer, not its last match', async () => {
  // The filter matched line 5 only; lines 6..41 exist but do not match, so live must start after 41.
  const feed = new PagedLogs(async () => page([line(5)], false, 41), () => {});
  await feed.load();
  expect(feed.after).toBe(41);
  feed.append([line(42)]);
  expect(feed.state.lines.map(l => l.seq)).toEqual([5, 42]);
  expect(feed.state.capped).toBe(false);
  feed.dispose();
});

test('a history page without a valid latest is refused', async () => {
  for (const latest of [undefined, -1, 4, 1.5]) {
    const feed = new PagedLogs(async () => ({ lines: [line(5)], cursor: 5, capped: false, hasOlder: false, latest }), () => {});
    await feed.load();
    expect(feed.state.error).toBe('Invalid log history page.');
    feed.dispose();
  }
});

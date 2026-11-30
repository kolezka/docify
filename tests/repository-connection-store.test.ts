import { expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RepositoryConnectionStore } from '../src/core/repository-connection-store.ts';

test('reconnecting an installation does not revive a disconnected source binding', () => {
  const home = mkdtempSync(join(tmpdir(), 'docify-connection-test-'));
  const store = new RepositoryConnectionStore(home);
  try {
    const first = store.connect('10', { id: 41, account: 'Example' });
    expect(store.connect('10', { id: 41, account: 'Renamed' }).key).toBe(first.key);
    expect(store.list('10')[0]?.account).toBe('Renamed');
    expect(store.list('11')).toEqual([]);
    store.disconnect(first.key);
    expect(store.get('10', first.key)).toBeNull();
    expect(store.connect('10', { id: 41, account: 'Renamed' }).key).not.toBe(first.key);
  } finally { store.close(); }
});

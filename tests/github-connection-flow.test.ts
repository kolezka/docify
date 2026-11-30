import { test, expect } from 'bun:test';
import { RepositoryConnectionFlow } from '../src/http/repository-connection-flow.ts';

const config = { clientId: 'client', clientSecret: 'secret', redirectUri: 'https://docs.example/auth/repositories/callback', appId: '10' };

test('the initiating session exchanges the code once, with its own PKCE verifier', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const flow = new RepositoryConnectionFlow(config, async (url, init) => {
    calls.push({ url, init });
    return Response.json(url.endsWith('/access_token') ? { access_token: 'fixture' } : { total_count: 1, installations: [{ id: 42, account: { login: 'org' }, app_id: 10, suspended_at: null }] });
  });
  const link = new URL(flow.start('session-a'));
  const state = link.searchParams.get('state')!;
  expect(link.origin).toBe('https://github.com');
  expect(link.searchParams.get('code_challenge_method')).toBe('S256');
  await expect(flow.finish('session-b', state, 'code')).rejects.toThrow('Invalid or expired');
  expect(calls).toHaveLength(0);
  expect(await flow.finish('session-a', state, 'code')).toEqual([{ id: 42, account: 'org' }]);
  const verifier = JSON.parse(String(calls[0]!.init.body)).code_verifier;
  expect(link.searchParams.get('code_challenge')).toBe(new Bun.CryptoHasher('sha256').update(verifier).digest('base64url'));
  await expect(flow.finish('session-a', state, 'code')).rejects.toThrow('Invalid or expired');
  expect(calls).toHaveLength(2);
});

test('expired connection state cannot exchange a code', async () => {
  let time = 0;
  const flow = new RepositoryConnectionFlow(config, async () => { throw Error('unexpected network request'); }, () => time);
  const state = new URL(flow.start('session')).searchParams.get('state')!;
  time += 600_001;
  await expect(flow.finish('session', state, 'code')).rejects.toThrow('Invalid or expired');
});

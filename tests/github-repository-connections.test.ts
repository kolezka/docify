import { expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import * as provider from '../src/http/github-repository-connections.ts';

const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const installation = { id: 41, account: 'Example' };
const config = { appId: '10', privateKey };

test('connection discovery lists only active installations of our app granted to the authorizing user', async () => {
  const requests: string[] = [];
  const installations = await provider.authorizedInstallations('10', 'fixture', async (url, init) => {
    requests.push(url);
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer fixture');
    expect(init.redirect).toBe('error');
    return Response.json({ total_count: 3, installations: [
      { id: 41, app_id: 10, suspended_at: null, account: { login: 'Example' } },
      { id: 42, app_id: 11, suspended_at: null, account: { login: 'Other' } },
      { id: 43, app_id: 10, suspended_at: '2026-01-01', account: { login: 'Suspended' } },
    ] });
  });
  expect(installations).toEqual([installation]);
  expect(requests).toEqual(['https://api.github.com/user/installations?per_page=100&page=1']);
});

test('malformed installation responses are not successful empty lists', async () => {
  await expect(provider.authorizedInstallations('10', 'fixture', async () => Response.json({}))).rejects.toThrow('Invalid GitHub installation response');
});

test('pull requests only read access to the assigned repository', async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const token = await provider.repositoryToken(config, installation, 'https://github.com/example/docs.git', async (url, init) => {
    calls.push({ url, init });
    return Response.json({ token: 'fixture' });
  });
  expect(token).toBe('fixture');
  expect(calls.map(c => [c.url, JSON.parse(String(c.init.body)), c.init.redirect])).toEqual([['https://api.github.com/app/installations/41/access_tokens', { repositories: ['docs'], permissions: { contents: 'read' } }, 'error']]);
});

test('a different host, account, or ambiguous path cannot receive a repository token', async () => {
  for (const url of ['https://example.invalid/example/docs', 'https://github.com/other/docs', 'https://github.com/example/docs/extra', 'https://github.com:81/example/docs', 'https://github.com/example/%2Fdocs']) {
    let called = false;
    await expect(provider.repositoryToken(config, installation, url, async () => { called = true; return Response.json({ token: 'wrong' }); })).rejects.toThrow(/repository/i);
    expect(called).toBe(false);
  }
});

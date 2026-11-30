import { createSign } from 'node:crypto';

type AppCredentials = { appId: string; privateKey: string };
export type Installation = { id: number; account: string };
type Transport = (url: string, init: RequestInit) => Promise<Response>;

export async function authorizedInstallations(appId: string, userToken: string, request: Transport = fetch): Promise<Installation[]> {
  const installations: Installation[] = [];
  for (let page = 1; page <= 100; page++) {
    const response = await request(`https://api.github.com/user/installations?per_page=100&page=${page}`, {
      redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: `Bearer ${userToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Docify' },
    });
    if (!response.ok) throw new Error(`GitHub installation lookup failed (${response.status})`);
    const body = await response.json();
    const invalid = () => new Error('Invalid GitHub installation response');
    if (!Array.isArray(body?.installations) || !Number.isSafeInteger(body.total_count) || body.total_count < 0) throw invalid();
    for (const item of body.installations) {
      if (!Number.isSafeInteger(item?.app_id) || !Number.isSafeInteger(item?.id) || item.id < 1 || typeof item.account?.login !== 'string' || !item.account.login || !(item.suspended_at === null || typeof item.suspended_at === 'string')) throw invalid();
      if (String(item.app_id) === appId && item.suspended_at === null) installations.push({ id: item.id, account: item.account.login });
    }
    if ((page - 1) * 100 + body.installations.length >= body.total_count) return installations;
    if (body.installations.length !== 100) throw invalid();
  }
  throw new Error('GitHub installation list exceeds the supported limit');
}

export function repositoryName(account: string, locator: string): string {
  const parts = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)\/?$/i.exec(locator);
  const repo = parts?.[2]?.replace(/\.git$/i, '');
  if (!parts || !repo || repo === '.' || repo === '..' || parts[1]!.toLowerCase() !== account.toLowerCase()) throw new Error('Repository must belong to the connected GitHub account');
  return repo;
}

export async function repositoryToken(config: AppCredentials, installation: Installation, locator: string, request: Transport = fetch): Promise<string> {
  const repo = repositoryName(installation.account, locator);
  if (!Number.isSafeInteger(installation.id) || installation.id <= 0) throw new Error('Invalid GitHub installation');
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const payload = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: config.appId })}`;
  const signature = createSign('RSA-SHA256').update(payload).sign(config.privateKey, 'base64url');
  const response = await request(`https://api.github.com/app/installations/${installation.id}/access_tokens`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${payload}.${signature}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'Docify' },
    body: JSON.stringify({ repositories: [repo], permissions: { contents: 'read' } }),
  });
  if (!response.ok) throw new Error(`GitHub refused repository access (${response.status})`);
  const data = await response.json() as { token?: unknown };
  if (typeof data?.token !== 'string' || !data.token) throw new Error('GitHub returned no repository token');
  return data.token;
}

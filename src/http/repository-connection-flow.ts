import { createHash, randomBytes } from 'node:crypto';
import { githubAuthorizeUrl } from './github-oauth.ts';
import { authorizedInstallations, type Installation } from './github-repository-connections.ts';

type Config = { appId: string; clientId: string; clientSecret: string; redirectUri: string };
type Requester = (url: string, init: RequestInit) => Promise<Response>;
const nonce = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');

export class RepositoryConnectionFlow {
  private pending = new Map<string, { owner: string; verifier: string; expires: number }>();
  constructor(private config: Config, private request: Requester = fetch, private now = Date.now) {}

  start(sessionIdentity: string): string {
    if (!sessionIdentity) throw new Error('Administrator session required');
    const owner = digest(sessionIdentity);
    const now = this.now();
    for (const [key, entry] of this.pending) if (entry.expires <= now || entry.owner === owner) this.pending.delete(key);
    if (this.pending.size >= 256) throw new Error('Too many pending GitHub connections');
    const state = nonce();
    const verifier = nonce();
    this.pending.set(state, { owner, verifier, expires: now + 600_000 });
    const url = new URL(githubAuthorizeUrl(this.config, state));
    url.searchParams.set('code_challenge', digest(verifier));
    url.searchParams.set('code_challenge_method', 'S256');
    return url.href;
  }

  async finish(sessionIdentity: string, state: string, code: string): Promise<Installation[]> {
    const entry = this.pending.get(state);
    if (!entry || entry.expires <= this.now() || entry.owner !== digest(sessionIdentity)) throw new Error('Invalid or expired GitHub connection');
    this.pending.delete(state);
    const response = await this.request('https://github.com/login/oauth/access_token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: this.config.clientId, client_secret: this.config.clientSecret, redirect_uri: this.config.redirectUri, code_verifier: entry.verifier, code }),
    });
    if (!response.ok) throw new Error(`GitHub authorization failed (${response.status})`);
    const data = await response.json();
    if (typeof data?.access_token !== 'string' || !data.access_token) throw new Error('GitHub refused the authorization code');
    return authorizedInstallations(this.config.appId, data.access_token, this.request);
  }
}

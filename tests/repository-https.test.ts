import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fetchRepository, repositoryCacheDirectory } from '../src/core/repository.ts';
import { newDocify } from './helpers.ts';
import { search, sources } from '../src/core/search.ts';
import { DEFAULT_LIMITS } from '../src/core/collect.ts';

test('authenticated HTTPS pulls read new commits from the same cache and reject a revoked credential', async () => {
  const root = mkdtempSync(join(tmpdir(), 'docify-https-'));
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    const cert = join(root, 'cert.pem'), key = join(root, 'key.pem');
    const conf = join(root, 'tls.cnf');
    writeFileSync(conf, '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\n');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-config', conf, '-keyout', key, '-out', cert], { stdio: 'pipe' });
    const remote = join(root, 'origin');
    mkdirSync(remote);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: remote });
    git('init', '--quiet', '--template=');
    function commit(text: string) {
      writeFileSync(join(remote, 'README.md'), text);
      git('add', 'README.md');
      git('-c', 'user.email=test@example.invalid', '-c', 'user.name=Fixture', '-c', 'commit.gpgSign=false', 'commit', '-qm', text);
    }
    let revoked = false, rejected = 0, publicAccess = false, requests = 0;
    const token = 'ephemeral-test-credential';
    const header = 'Basic ' + Buffer.from('x-access-token:' + token).toString('base64');
    server = Bun.serve({ hostname: '127.0.0.1', port: 0, tls: { cert: readFileSync(cert), key: readFileSync(key) }, async fetch(req) {
      requests++;
      if (revoked || (!publicAccess && req.headers.get('authorization') !== header)) { rejected++; return new Response(null, { status: 403 }); }
      const url = new URL(req.url);
      const r = spawnSync('git', ['http-backend'], { input: Buffer.from(await req.arrayBuffer()), env: { ...process.env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', PATH_INFO: url.pathname, QUERY_STRING: url.search.slice(1), REQUEST_METHOD: req.method, CONTENT_TYPE: req.headers.get('content-type') ?? '' } });
      const split = r.stdout.indexOf('\r\n\r\n');
      if (r.status !== 0 || split < 0) throw Error('Git HTTP fixture failed');
      const headers = new Headers();
      for (const line of r.stdout.subarray(0, split).toString().split('\r\n')) { const n = line.indexOf(':'); headers.set(line.slice(0, n), line.slice(n + 1).trim()); }
      return new Response(r.stdout.subarray(split + 4), { headers, status: Number(headers.get('Status')?.slice(0, 3) ?? 200) });
    } });
    const url = `https://127.0.0.1:${server.port}/origin/.git`;
    const cache = repositoryCacheDirectory(root, 'fixture', url);
    execFileSync('git', ['init', '--quiet', '--bare', '--template=', cache]);
    execFileSync('git', ['--git-dir', cache, 'config', 'http.sslCAInfo', cert]);
    const pull = () => fetchRepository(url, DEFAULT_LIMITS, [], undefined, cache, token);
    commit('first revision');
    expect(new TextDecoder().decode((await pull())[0]!.bytes)).toBe('first revision');
    commit('second revision');
    expect(new TextDecoder().decode((await pull())[0]!.bytes)).toBe('second revision');
    expect(execFileSync('git', ['--git-dir', cache, 'rev-parse', 'refs/docify/pulled']).toString()).toBe(git('rev-parse', 'HEAD').toString());
    revoked = true;
    await expect(pull()).rejects.toThrow('Repository fetch failed');
    expect(rejected).toBeGreaterThan(0);
    expect(readFileSync(join(cache, 'config'), 'utf8')).not.toContain(header);

    const home = join(root, 'store');
    const d = newDocify(home);
    try {
      publicAccess = true; revoked = false;
      const source = d.addSource({ library: 'fixture', kind: 'git', locator: url });
      const sourceCache = join(home, "repositories", createHash("sha256").update(`${source.id}\0${url}`).digest("hex"));
      execFileSync('git', ['clone', '--no-checkout', '--template=', remote, sourceCache]);
      execFileSync('git', ['-C', sourceCache, 'config', 'http.sslCAInfo', cert]);
      await d.prepare(source.id, { graph: false });
      const active = d.requireSource(source.id).active_generation;
      expect(active).not.toBeNull();
      revoked = true;
      await expect(d.prepare(source.id, { graph: false })).rejects.toThrow();
      expect(d.requireSource(source.id).active_generation).toBe(active);
      expect(sources(d)[0]?.state).toBe('stale');
      const beforeSearch = requests;
      const result = await search(d, { library: 'fixture', mode: 'lexical', query: 'second revision' });
      expect(result.hits[0]?.excerpt).toContain('second revision');
      expect(requests).toBe(beforeSearch);
    } finally { d.close(); }
  } finally { server?.stop(true); rmSync(root, { recursive: true, force: true }); }
}, 15000);

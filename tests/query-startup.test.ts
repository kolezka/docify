import { expect, test } from 'bun:test';
import { existsSync, chmodSync, statSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { newDocify, tempDir } from './helpers.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const cli = join(import.meta.dir, '..', 'src', 'cli.ts');
test('starting stdio MCP preserves existing store permissions; querying an absent CLI store does not initialize it', async () => {
  const root = tempDir(), home = join(root, 'store');
  const client = new Client({name:'readonly-startup', version:'1'});
  try {
    const env = { ...process.env, DOCIFY_HOME: home } as Record<string,string>;
    const result = Bun.spawnSync([process.execPath, cli, 'sources', '--json'], { env });
    expect(existsSync(home)).toBe(false);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual([]);
    const d = newDocify(home); d.addSource({ library: 'example', kind: 'local', locator: root }); d.close();
    chmodSync(home, 0o750);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli,'mcp'], env }));
    const r = await client.callTool({name:'docs_sources', arguments:{}});
    expect(JSON.stringify(r.content)).toContain('example@unknown');
    expect(statSync(home).mode & 0o777).toBe(0o750);
  } finally { await client.close(); rmSync(root, {recursive:true,force:true}); }
});

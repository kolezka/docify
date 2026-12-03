import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { newDocify, tempDir, writeDocs } from "./helpers.ts";

// A real stdio client and CLI process share one prepared, temporary store. No hosted credentials.
test("a CLI range can resume an MCP page, but cannot replay it after refresh", async () => {
  const home = tempDir();
  const dir = tempDir();
  const d = newDocify(home);
  const cli = join(import.meta.dir, "..", "src", "cli.ts");
  const client = new Client({ name: "line-test", version: "0" });
  const env = { ...process.env, DOCIFY_HOME: home } as Record<string, string>;
  try {
    const lines = Array.from({ length: 60 }, (_, i) => `Value ${i}: configured in this snapshot.\n`);
    writeDocs(dir, { "ref.md": "# Header\n" + lines.join("") + "outside requested range\n" });
    const { id } = d.addSource({ library: "transport", version: "1", kind: "local", locator: dir });
    await d.prepare(id, { graph: false });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, "mcp"], env }));
    const call = async (args: Record<string, unknown>) => {
      const r = await client.callTool({ name: "docs_open", arguments: { source: id, path: "ref.md", ...args } });
      expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
      return (r.content as { text: string }[])[0]!.text;
    };
    const exact = Bun.spawnSync([process.execPath, cli, "grep", "VALUE 37:", "--ignore-case", "--source", id, "--path-glob", "*.md", "--context-lines", "0", "--json"], { env });
    expect(exact.exitCode, exact.stderr.toString()).toBe(0);
    const result = JSON.parse(exact.stdout.toString());
    expect(result.status).toBe("ok");
    expect(result.hits).toHaveLength(1);
    const hit = result.hits[0];
    expect(hit).toMatchObject({ source: id, path: "ref.md", line: 39 });
    expect(await call({ start_line: hit.line, end_line: hit.line, expected_revision: hit.revision })).toContain(`39\t${lines[37]!.trimEnd()}`);
    const first = await call({ start_line: 2, end_line: 61, max_tokens: 300 });
    expect(first).toContain("Value 0:");
    expect(first).not.toContain("# Header");
    expect(first).not.toContain("outside requested range");
    const cursor = /^cursor: (\S+)$/m.exec(first)?.[1];
    const revision = /^revision: (\S+)$/m.exec(first)?.[1];
    expect(cursor).toBeTruthy();
    expect(revision).toBeTruthy();
    const next = Bun.spawnSync([process.execPath, cli, "open", id, "ref.md", "--cursor", cursor!, "--expected-revision", revision!, "--max-tokens", "3000", "--json"], { env });
    expect(next.exitCode, next.stderr.toString()).toBe(0);
    const page = JSON.parse(next.stdout.toString());
    expect(page.status).toBe("ok");
    expect(page.cursor).toBeNull();
    expect(page.startLine).toBeGreaterThan(2);
    expect(page.content).toBe(lines.slice(page.startLine - 2).join(""));
    writeFileSync(join(dir, "ref.md"), "# Header\n\nReplacement generation.\n");
    await d.prepare(id, { graph: false });
    expect(await call({ cursor })).toContain("status: generation_changed");
    expect(await call({ start_line: 2, expected_revision: revision })).toContain("status: generation_changed");
  } finally {
    await client.close();
    d.close();
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

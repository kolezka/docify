import { expect, test } from "bun:test";
import { join } from "node:path";

const manifestPath = join(import.meta.dir, "..", "integrations/claude-code/docify/.claude-plugin/plugin.json");

// The token must come from a sensitive userConfig option, never from the user's environment.
test("Claude Code plugin takes its MCP URL and token from userConfig", async () => {
  const manifest = await Bun.file(manifestPath).json();
  const server = manifest.mcpServers.docify;

  expect(manifest.userConfig?.token).toMatchObject({ type: "string", sensitive: true });
  expect(manifest.userConfig?.url).toMatchObject({ type: "string", default: "https://docify.raqz.link/mcp" });
  expect(manifest.userConfig?.url?.sensitive).toBeUndefined();
  expect(server.url).toBe("${user_config.url}");
  expect(server.headers.Authorization).toBe("Bearer ${user_config.token}");
  expect(JSON.stringify(server)).not.toContain("DOCIFY_MCP_");
});

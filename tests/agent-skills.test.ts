import { expect, test } from "bun:test";
import { join } from "node:path";

const skill = (client: string) => Bun.file(join(import.meta.dir, "..", "integrations", client, "docify/skills/docify/SKILL.md")).text();

test("Claude Code and Codex ship the same Docify skill", async () => {
  const [claude, codex] = await Promise.all([skill("claude-code"), skill("codex")]);
  expect(claude).toBe(codex);
  expect(claude).toStartWith("---\nname: docify\ndescription: ");
});

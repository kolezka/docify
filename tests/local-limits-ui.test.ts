import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { addLimitsBody, draftOf, limitDraftErrors, limitFieldOf, limitPatchBody, limitText, settingLimitError } from "../src/web/lib/local-limits.ts";

const MAX_MB = Math.floor(Number.MAX_SAFE_INTEGER / 1_000_000);

test("blank inherits, zero is unlimited, and anything else must be a whole number in range", () => {
  expect(limitDraftErrors({ maxDocuments: "", maxTotalMb: "  " })).toEqual({});
  expect(limitDraftErrors({ maxDocuments: "0", maxTotalMb: "0" })).toEqual({});
  expect(limitDraftErrors({ maxDocuments: "25000", maxTotalMb: String(MAX_MB) })).toEqual({});
  for (const bad of ["-1", "1.5", "abc", "1e3", String(MAX_MB + 1)]) expect(limitDraftErrors({ maxDocuments: "", maxTotalMb: bad }).maxTotalMb).toBeString();
  expect(limitDraftErrors({ maxDocuments: "-3", maxTotalMb: "" }).maxDocuments).toBeString();
});

test("a new folder sends only the fields filled in, and nothing when both are blank", () => {
  expect(addLimitsBody({ maxDocuments: "", maxTotalMb: "" })).toBeUndefined();
  expect(addLimitsBody({ maxDocuments: "0", maxTotalMb: "" })).toEqual({ maxDocuments: 0 });
  expect(addLimitsBody({ maxDocuments: "12000", maxTotalMb: "5" })).toEqual({ maxDocuments: 12000, maxTotalMb: 5 });
});

test("editing sends changed fields only, null for a cleared one, and nothing when unchanged", () => {
  const saved = { maxDocuments: 0, maxTotalMb: 7 };
  expect(limitPatchBody(saved, draftOf(saved))).toBeUndefined();
  expect(limitPatchBody(saved, { maxDocuments: "0", maxTotalMb: "" })).toEqual({ maxTotalMb: null });
  expect(limitPatchBody(saved, { maxDocuments: "500", maxTotalMb: "7" })).toEqual({ maxDocuments: 500 });
  expect(limitPatchBody({}, { maxDocuments: "", maxTotalMb: "0" })).toEqual({ maxTotalMb: 0 });
  expect(limitPatchBody(null, { maxDocuments: "", maxTotalMb: "" })).toBeUndefined();
  expect(draftOf({ maxDocuments: 0 })).toEqual({ maxDocuments: "0", maxTotalMb: "" });
  expect(draftOf(undefined)).toEqual({ maxDocuments: "", maxTotalMb: "" });
});

test("values read as limits, with zero as no limit", () => {
  expect(limitText("maxDocuments", 10_000)).toBe("10,000 documents");
  expect(limitText("maxDocuments", 1)).toBe("1 document");
  expect(limitText("maxTotalMb", 50)).toBe("50 MB");
  expect(limitText("maxDocuments", 0)).toBe("No limit");
  expect(limitText("maxTotalMb", 0)).toBe("No limit");
});

test("global settings accept zero and whole numbers up to the server maximum", () => {
  expect(settingLimitError("localMaxDocuments", 10_000)).toBeNull();
  expect(settingLimitError("localMaxTotalMb", 0)).toBeNull();
  expect(settingLimitError("localMaxTotalMb", MAX_MB)).toBeNull();
  for (const bad of [undefined, null, Number.NaN, -1, 2.5, MAX_MB + 1]) expect(settingLimitError("localMaxTotalMb", bad)).toBeString();
});

test("server field names map to the override field they name", () => {
  expect(limitFieldOf("localLimits.maxDocuments")).toBe("maxDocuments");
  expect(limitFieldOf("localLimits.maxTotalMb")).toBe("maxTotalMb");
  expect(limitFieldOf("localLimits")).toBe("maxDocuments");
  expect(limitFieldOf("ignore")).toBeNull();
  expect(limitFieldOf(null)).toBeNull();
});

// The overrides exist only for local folders; URL and Git forms must not grow them.
test("override fields appear only for local sources, with labels and an inherit hint", () => {
  const read = (name: string) => readFileSync(new URL(`../src/web/views/${name}`, import.meta.url), "utf8");
  const add = read("AddSourceSheet.svelte");
  const start = add.indexOf('{#if kind === "local"}\n        <fieldset');
  expect(start).toBeGreaterThan(0);
  const block = add.slice(start, add.indexOf("{/if}", start));
  expect(block).toContain('limitField("maxDocuments", "add-local-max-documents"');
  expect(block).toContain('limitField("maxTotalMb", "add-local-max-total-mb"');
  expect(add).toContain("<label for={id}");
  expect(add).toContain('aria-describedby="{id}-note"');
  expect(add).toMatch(/kind === "local" \? addLimitsBody/);

  const page = read("SourcePage.svelte");
  expect(page).toContain('{#if s.kind === "local" && session.admin}\n            <Group title="Collection limits"');
  expect(page).toContain('localLimitField("maxDocuments", "source-local-max-documents"');
  expect(page).toContain("<Row {label} for={id}>");

  const settings = read("Settings.svelte");
  expect(settings).toContain('id: "local", title: "Local Sources"');
  expect(settings).toMatch(/field\(form, "localMaxDocuments"/);
  expect(settings).toMatch(/field\(form, "localMaxTotalMb"/);
});

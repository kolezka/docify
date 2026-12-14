import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { compile } from "svelte/compiler";

const WEB = join(import.meta.dir, "..", "src", "web");

// A local named `state`, `derived` or `effect` turns `$state` into a store read. The component
// still compiles and the bundle builds, but it throws when it mounts and the view stays empty.
test("no component shadows a rune with a local of the same name", () => {
  const files = [...new Bun.Glob("**/*.svelte").scanSync(WEB)].sort();
  expect(files.length).toBeGreaterThan(10);
  const conflicts: string[] = [];
  for (const file of files) {
    const { warnings } = compile(readFileSync(join(WEB, file), "utf8"), { filename: file, generate: "client" });
    for (const w of warnings) if (w.code === "store_rune_conflict") conflicts.push(`${file}:${w.start?.line}`);
  }
  expect(conflicts).toEqual([]);
});

// A button in a form without a type is a submit button, and Enter in a field clicks the first one.
// A Cancel placed before the real submit button then closes the dialog instead of submitting it. bits-ui
// renders Close without a type; its Triggers already say type="button".
test("every button inside a form says its type", async () => {
  const { parse } = await import("svelte/compiler");
  const files = [...new Bun.Glob("**/*.svelte").scanSync(WEB)].sort();
  const untyped: string[] = [];
  const walk = (node: any, inForm: boolean, file: string, src: string) => {
    if (!node || typeof node !== "object") return;
    const name: string | undefined = node.type === "RegularElement" || node.type === "Component" ? node.name : undefined;
    const form = inForm || name === "form";
    if (inForm && (name === "button" || /\.Close$/.test(name ?? ""))) {
      const typed = node.attributes?.some((a: any) => a.type === "Attribute" && a.name === "type");
      if (!typed) untyped.push(`${file}:${src.slice(0, node.start).split("\n").length} <${name}>`);
    }
    for (const key of ["fragment", "nodes", "consequent", "alternate", "body"]) {
      const child = node[key];
      if (Array.isArray(child)) for (const c of child) walk(c, form, file, src);
      else if (child) walk(child, form, file, src);
    }
  };
  for (const file of files) {
    const src = readFileSync(join(WEB, file), "utf8");
    walk(parse(src, { modern: true }).fragment, false, file, src);
  }
  expect(untyped).toEqual([]);
});

// A refusal message sits under its row. Inside the shrink-0 status cell its long text widened the cell
// until the source id truncated to nothing and the message was cut off at the dialog edge.
test("the group dialog shows a refusal message outside the non-shrinking status cell", async () => {
  const { parse } = await import("svelte/compiler");
  const src = readFileSync(join(WEB, "components/GroupRunDialog.svelte"), "utf8");
  const offenders: number[] = [];
  const walk = (node: any, inShrink: boolean) => {
    if (!node || typeof node !== "object") return;
    let shrink = inShrink;
    if (node.type === "RegularElement") {
      const cls = node.attributes?.find((a: any) => a.name === "class");
      shrink ||= !!cls && src.slice(cls.start, cls.end).includes("shrink-0");
    }
    if (node.type === "ExpressionTag" && shrink && src.slice(node.start, node.end).includes("o.message")) offenders.push(src.slice(0, node.start).split("\n").length);
    for (const key of ["fragment", "nodes", "consequent", "alternate", "body"]) {
      const child = node[key];
      if (Array.isArray(child)) for (const c of child) walk(c, shrink);
      else if (child) walk(child, shrink);
    }
  };
  walk(parse(src, { modern: true }).fragment, false);
  expect(offenders).toEqual([]);
});

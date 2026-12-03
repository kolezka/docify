import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { documentNodeId } from "../src/core/docify.ts";
import { graphView } from "../src/core/graph-view.ts";
import { stagedName, type GraphRunResult } from "../src/core/graph.ts";
import { documentLinks, extractHrefs, LinkResolver, rewriteLinksForGraph } from "../src/core/links.ts";
import { normalize } from "../src/core/normalize.ts";
import { fakeGraph, newDocify, tempDir, writeDocs } from "./helpers.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

test("links normalization drops are still read from the raw HTML and MDX", () => {
  const html = `<html><body><main><p>See <a href="../b/">B</a>.</p></main><p>Also <a href="/docs/e">E</a>.</p></body></html>`;
  // Normalization keeps only <main>, so a content link outside it is gone from the Markdown.
  expect(normalize(html, "html").markdown).not.toContain("/docs/e");
  expect(extractHrefs(html, "html")).toEqual(["../b/", "/docs/e"]);

  const mdx = '# T\n<Card href="/docs/z" title="Z" />\nSee [B](./b.md) and [ref][r].\n\n```md\n[example](./nope.md)\n```\n\n[r]: ./c.md\n';
  expect(normalize(mdx, "mdx").markdown).not.toContain("/docs/z");
  expect(extractHrefs(mdx, "mdx").sort()).toEqual(["./b.md", "./c.md", "/docs/z"]);
});

test("hrefs resolve to snapshot documents across route spellings and leave the snapshot otherwise", () => {
  const docs = [
    { path: "guide/install", url: "https://x.dev/docs/guide/install" },
    { path: "guide/index.html", url: "https://x.dev/docs/guide/index.html" },
    { path: "api.md", url: null },
    { path: "sub/README.md", url: null },
  ];
  const r = new LinkResolver(docs);
  const page = docs[0]!;
  expect(r.resolve(page, "./")).toBe("guide/index.html");
  // A link to itself resolves; documentLinks drops it.
  expect(r.resolve(page, "/docs/guide/install.md#flags")).toBe("guide/install");
  expect(r.resolve(page, "https://x.dev/docs/guide/?tab=1")).toBe("guide/index.html");
  expect(r.resolve(page, "https://other.dev/docs/guide/")).toBeNull();
  expect(r.resolve(page, "mailto:a@b.c")).toBeNull();
  expect(r.resolve(page, "#top")).toBeNull();
  const local = docs[2]!;
  expect(r.resolve(local, "./sub/")).toBe("sub/README.md");
  expect(r.resolve(local, "sub/README.md")).toBe("sub/README.md");
  expect(r.resolve(local, "../outside.md")).toBeNull();
});

test("a target linked from most pages is navigation, not a link worth an edge", () => {
  const docs = ["a", "b", "c", "d", "e", "f"].map((p) => ({
    path: `${p}.md`,
    url: null,
    kind: "markdown" as const,
    raw: `# ${p}\n[Home](./a.md)${p === "b" ? " [see c](./c.md)" : ""}\n`,
  }));
  const g = documentLinks(docs);
  expect(g.navigation).toEqual(["a.md"]);
  expect(g.links).toEqual([{ from: "b.md", to: "c.md" }]);
});

test("a malformed percent escape in an href or a document URL leaves no edge and throws nothing", () => {
  const docs = [
    { path: "a.md", url: "https://x.dev/docs/a.md", kind: "markdown" as const, raw: "Growth of [100%](./100%.md) and [b](./b.md).\n" },
    { path: "b.md", url: "https://x.dev/docs/b.md", kind: "markdown" as const, raw: "" },
    { path: "c%zz", url: "https://x.dev/docs/a%zz", kind: "markdown" as const, raw: "" },
    { path: "d.md", url: "https://100%.invalid/d.md", kind: "markdown" as const, raw: "[b](https://x.dev/docs/b.md)" },
  ];
  expect(documentLinks(docs).links).toEqual([{ from: "a.md", to: "b.md" }]);
  const r = new LinkResolver(docs);
  expect(r.resolve(docs[1]!, "./100%.md")).toBeNull();
  expect(rewriteLinksForGraph(docs[0]!, docs[0]!.raw, r, (p) => `S_${p}`)).toBe("Growth of [100%](./100%.md) and [b](S_b.md).\n");
});

test("HTML links inside nav, aside, header and footer are page chrome, not links", () => {
  const html =
    `<html><body><header><a href="/docs/h">H</a></header><nav class="side"><a href="/docs/n">N</a></nav>` +
    `<main><p>See <a href="/docs/m">M</a>.</p><aside><a href="/docs/s">S</a></aside></main>` +
    `<FOOTER><a href="/docs/f">F</a></FOOTER><p><a href="/docs/t">T</a></p></body></html>`;
  expect(extractHrefs(html, "html")).toEqual(["/docs/m", "/docs/t"]);
  // A section sidebar repeated on every page of the section joins no pages.
  const docs = Array.from({ length: 10 }, (_, i) => ({
    path: `s/p${i}.html`,
    url: `https://x.dev/docs/s/p${i}.html`,
    kind: "html" as const,
    raw: `<body><nav>${Array.from({ length: 10 }, (_, j) => `<a href="/docs/s/p${j}.html">p</a>`).join("")}</nav><main>${i === 0 ? '<a href="p1.html">next</a>' : "x"}</main></body>`,
  }));
  expect(documentLinks(docs).links).toEqual([{ from: "s/p0.html", to: "s/p1.html" }]);
});

test("HTML comments hold no links, commented-out markup and conditional comments included", () => {
  expect(extractHrefs(`<p><a href="c.html">c</a></p><!-- <script>document.write('<a href="old.html">old</a>');</script> -->`, "html")).toEqual(["c.html"]);
  expect(extractHrefs('<!-- <a href="old.html">old</a> --><p><a href="c.html">c</a></p>', "html")).toEqual(["c.html"]);
  expect(extractHrefs('<!--[if IE]><link rel="stylesheet" href="ie.css"><a href="ie.html">IE</a><![endif]--><a href="c.html">c</a>', "html")).toEqual(["c.html"]);
  // A comment inside content does not end it, and one that never closes hides nothing, as before.
  expect(extractHrefs('<main><a href="a.html">a</a><!-- x --><a href="b.html">b</a></main>', "html")).toEqual(["a.html", "b.html"]);
  expect(extractHrefs('<a href="a.html">a</a><!-- <a href="b.html">b</a>', "html")).toEqual(["a.html", "b.html"]);
});

test("fences at any indentation, links across a line break and stray chrome tags read as before", () => {
  // A fence inside a list item or an MDX component is indented four spaces or more, or by a tab.
  const md = "1. Step\n\n    ```md\n    [ex](./nope.md)\n    ```\n\t```\n[tab](./nope.md)\n\t```\n- x\n   ```\n   [e](./nope.md)\n     ```\n[b](./b.md)\n";
  expect(extractHrefs(md, "markdown")).toEqual(["./b.md"]);
  expect(extractHrefs('[B](\nb.md) and\n[r]:\n  r.md\n<Card href=\n"c.md" />', "mdx")).toEqual(["b.md", "r.md", "c.md"]);
  const r = new LinkResolver([{ path: "a.md", url: null }, { path: "b.md", url: null }]);
  expect(rewriteLinksForGraph({ path: "a.md", url: null }, "[B](\nb.md)\n    ```\n    [x](b.md)\n    ```\n", r, (p) => `S_${p}`)).toBe("[B](\nS_b.md)\n    ```\n    [x](b.md)\n    ```\n");
  // An unclosed chrome tag, or one written as text, keeps the rest of the page.
  expect(extractHrefs('<main><a\nhref\n=\n"/docs/x">x</a></main>', "html")).toEqual(["/docs/x"]);
  expect(extractHrefs('<header>x<main><a href="/docs/a">a</a></main>', "html")).toEqual(["/docs/a"]);
  expect(extractHrefs('<script src="a.js"/><main><a href="/docs/a">a</a></main>', "html")).toEqual(["/docs/a"]);
  expect(extractHrefs('<title>The <nav> element</title><!-- <aside> --><main><a href="/docs/a">a</a></main>', "html")).toEqual(["/docs/a"]);
  // A nested chrome element does not end the outer one early.
  expect(extractHrefs('<nav><nav>in</nav><a href="/n">n</a></nav><aside><div><aside>x</aside></div><a href="/s">s</a></aside><a href="/m">m</a>', "html")).toEqual(["/m"]);
});

test("a fence line with no closer below and tag text in attribute values hide no links", () => {
  // A fence opened after a list marker closes inside its item; a longer fence needs a closer as long.
  expect(extractHrefs("- ```js\n  x\n  ```\n\n[Body](body.md)\n\n- ````js\n  y\n  ````\n", "markdown")).toEqual(["body.md"]);
  expect(extractHrefs("````js\n[Example](side.md)\n```\n", "markdown")).toEqual([]);
  expect(extractHrefs("> Note:\n>\n> > ```sh\n> > make check\n> > ```\n>\n> See [Troubleshooting](troubleshooting.md).\n", "markdown")).toEqual(["troubleshooting.md"]);
  expect(extractHrefs("> ```\n> > echo hi\n> > ```\n> ```\n> [T](t.md)\n", "markdown")).toEqual(["t.md"]);
  expect(extractHrefs("> > ```\n> > x\n>\n> See [T](t.md)\n", "markdown")).toEqual(["t.md"]);
  expect(extractHrefs("> > ```sh\n> > make check\n>\n> ```sh\n> make lint\n> ```\n>\n> See [T](t.md).\n", "markdown")).toEqual(["t.md"]);
  expect(extractHrefs("````\n[a](x.md)\n```\n[b](y.md)\n````\n[c](z.md)\n", "markdown")).toEqual(["z.md"]);
  expect(extractHrefs("- ```bash\n  npm i x\n  ```\n- then [Next](./b.md)\n\n[r]: ./c.md\n", "markdown")).toEqual(["./b.md", "./c.md"]);
  expect(extractHrefs("    ```\n    code\n\nSee [Body](body.md).\n", "markdown")).toEqual(["body.md"]);
  expect(extractHrefs(" ```\n[ex](ex.md)\n ```\n[ok](ok.md)\n", "markdown")).toEqual(["ok.md"]);
  expect(extractHrefs("- [See][r] [x][y]\n\n\t[r]: b.md\n[array\\[]: c.md\n", "markdown")).toEqual(["b.md", "c.md"]);
  // "<nav>" inside a quoted attribute value is text, not a tag.
  expect(extractHrefs('<nav aria-label="About </nav>"><a href="side.md">S</a></nav><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<p title="a><nav>"></p><a href="body.md">B</a><p title="b></nav>"></p>', "html")).toEqual(["body.md"]);
  // A self-closed SVG <title/> opens no raw text that would swallow the closing </nav>.
  const svg = '<nav><svg><title/></svg><a href="/n1">n</a></nav><main><a href="/c">c</a></main><nav><svg><title>t</title></svg><a href="/n2">n</a></nav><a href="/m">m</a>';
  expect(extractHrefs(svg, "html")).toEqual(["/c", "/m"]);
  // An unquoted value ending in "/" does not self-close a nav, and "<nav.item>" is no nav.
  expect(extractHrefs('<nav data-root=/docs/><a href="b.md">S</a></nav><a href="c.md">C</a>', "html")).toEqual(["c.md"]);
  expect(extractHrefs('<nav.item-link><a href="b.md">Body</a></nav.item-link>', "html")).toEqual(["b.md"]);
  expect(extractHrefs("See [B][book].\n\n\u00a0[book]: b.md\n", "markdown")).toEqual(["b.md"]);
  // An SVG <style/> opens no raw text, and a "</nav>" inside an iframe is text.
  expect(extractHrefs('<nav><svg><style/></svg><a href="side.md">S</a></nav><a href="body.md">B</a><svg><style>x</style></svg>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<nav><iframe></nav></iframe><a href="side.md">S</a></nav><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  // "/>" does not close a script: a browser reads up to "</script>" as script text.
  expect(extractHrefs('<script src="a.js"/><a href="in.md">x</a></script><a href="out.md">o</a>', "html")).toEqual(["out.md"]);
  // "/>" closes an element only inside SVG or MathML: an HTML <style/> still holds its CSS as text.
  expect(extractHrefs('<style/>a[href="side.md"]{color:red}</style><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<nav><a href="side.md">S</a><svg><script/></svg></nav><a href="body.md">B</a><script></script>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<svg/><nav><a href="side.md">S</a></nav><svg><g><p>x</p><style/><a href="in.md">x</a></style></svg><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<svg/><style/>a[href="side.md"]{}</style><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  // A reference label may span a CR line, as before; only "\n" ends it.
  expect(extractHrefs("[See the API][API settings]\r\r[API\rsettings]: body.md\r", "markdown")).toEqual(["body.md"]);
  expect(extractHrefs("\r[a\r[b]: x.md\r[c]:\r\n[d\n]: y.md\n[e]: z.md", "markdown")).toEqual(["x.md", "[d", "z.md"]);
  // A CR ends a line, as it did for the old multiline fence pattern.
  expect(extractHrefs("```\n[ex](example.md)\n```\r[body](body.md)\n", "markdown")).toEqual(["body.md"]);
  expect(rewriteLinksForGraph({ path: "a.md", url: null }, "```\r[b](b.md)\r```\r\n[b](b.md)\u2028x", new LinkResolver([{ path: "b.md", url: null }]), (p) => `S_${p}`)).toBe("```\r[b](b.md)\r```\r\n[b](S_b.md)\u2028x");
  // "![" inside link text is no image: the link counts when any "[" before its "]" is no image.
  const label = '[<span title="![alt">Image syntax</span>](b.md) ![img](i.md)';
  expect(extractHrefs(label, "markdown")).toEqual(["b.md"]);
  expect(rewriteLinksForGraph({ path: "a.md", url: null }, label, new LinkResolver([{ path: "b.md", url: null }, { path: "i.md", url: null }]), (p) => `S_${p}`)).toBe(label.replace("(b.md)", "(S_b.md)"));
  // In SVG, CDATA is text and a nav is an SVG element; a self-closed SVG script after a valueless attribute.
  expect(extractHrefs('<nav><svg><text><![CDATA[</nav>]]></text></svg><a href="side.md">S</a></nav><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<svg><text><![CDATA[<nav>]]></text></svg><a href="body.md">B</a><svg><text><![CDATA[</nav>]]></text></svg>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<nav><a href="side.md">S</a><svg><script data-inline/></svg></nav><a href="body.md">B</a><script></script>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<svg><nav/></svg><svg><nav></nav></svg><a href="body.md">B</a></nav>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<nav><svg><a href="side.md">S</a></nav><a href="body.md">B</a><nav><a href="next.md">N</a></nav>', "html")).toEqual(["body.md"]);
  // "<!--<script>" in a script hides the next "</script>", as in a browser.
  expect(extractHrefs('<script>x = "<!--<script></script>"; y = "<a href=\'side.md\'>";</script>--></script><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<script><!--</script><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  // "<!---->" inside an escape ends it.
  expect(extractHrefs('<script>["<!--x<!----><script>","<a href=\'side.md\'>"]</script><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<script>a = "<!--x<!----><script>";</script><a href="body.md">B</a><script>--></script>', "html")).toEqual(["body.md"]);
  // An escape never closed: scripts end at their first end tag, as before.
  expect(extractHrefs('<a href="ok.md">ok</a><script>u = \'<a href="tpl.md">\'; t = "<!--<script>";</script><a href="body.md">B</a>', "html")).toEqual(["ok.md", "body.md"]);
  expect(extractHrefs('<script><!--<script> </script> <script>x = \'<a href="js.md">\'</script><script <a href="tag.md">x</script>', "html")).toEqual([]);
  // In SVG a script or style ends at its first end tag outside CDATA.
  expect(extractHrefs('<nav><svg><style><![CDATA[a::after { content: "</style></nav>"; }]]></style></svg><a href="side.md">S</a></nav><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<nav><svg><script><!-- </script></nav> --></script></svg><a href="side.md">S</a></nav><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  // "<!-->" is a whole comment; "<?", "<!x" and "</ " open bogus comments that end at ">".
  expect(extractHrefs('<!--><script>t = \'<a href="tpl.md">\';</script><p><!--></p><nav><a href="side.md">S</a></nav><!-- end --><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<nav><?pi </nav>?><a href="side.md">S</a></nav><nav><!x </nav>><a href="s2.md">S</a></nav><nav></ </nav>><a href="s3.md">S</a></nav><!DOCTYPE html><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  // Text of textarea and title holds no links, a script written there included.
  expect(extractHrefs(`<textarea><script>const s='<a href="side.md">S</a>'</script></textarea><title>href="t.md"</title><a href="body.md">B</a>`, "html")).toEqual(["body.md"]);
  // An end tag ends at its ">" past quoted values.
  expect(extractHrefs('<nav><style></style data-x="> </nav>"><a href="side.md">S</a></nav><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  // In SVG a style holds elements: its end tag inside an attribute is no end tag.
  expect(extractHrefs('<svg><style><desc data-example="</style >">links</desc>a[href="side.md"]{color:red}</style></svg><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  // HTML inside MathML annotation-xml and SVG desc is HTML again, chrome included.
  expect(extractHrefs('<math><semantics><mi>x</mi><annotation-xml encoding="text/html"><nav><a href="side.md">S</a></nav></annotation-xml></semantics></math><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<math><annotation-xml encoding="text&#47;html"><nav><a href="side.md">S</a></nav></annotation-xml></math><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  const svgNote = '<math><semantics><mi>x</mi><annotation-xml encoding="image/svg+xml"><svg><foreignObject><nav><a href="side.md">S</a></nav></foreignObject></svg></annotation-xml></semantics></math>';
  expect(extractHrefs(`${svgNote}<a href="body.md">B</a>`, "html")).toEqual(["body.md"]);
  // Only start tags and text are HTML in a MathML text element: "</script>" still closes the script.
  expect(extractHrefs('<math><script><a href="side.md">x</a><mtext></script><a href="body.md">B</a>', "html")).toEqual(["body.md"]);
  // "</p>" and "</br>" leave SVG as their start tags do.
  expect(extractHrefs('<svg></p><script><script>--></script><a href="body.md"></p></script>', "html")).toEqual(["body.md"]);
  expect(extractHrefs('<svg><desc><nav><a href="side.md">S</a></nav></desc><a href="in.md">I</a></svg><a href="body.md">B</a>', "html")).toEqual(["in.md", "body.md"]);
  // A plain destination runs to whitespace or ")", parentheses before it included.
  expect(extractHrefs("See [bar](b.md#bar(int)), [v](b.md?v=(1)) and [init(_:)](init(_:)).", "markdown")).toEqual(["b.md#bar(int", "b.md?v=(1", "init(_:"]);
});

test("a root route and a route of encoded slashes stay different documents", () => {
  const docs = [
    { path: "index.html", url: "https://x.dev/", kind: "html" as const, raw: "" },
    { path: "%2F", url: "https://x.dev/%2F", kind: "html" as const, raw: "" },
    { path: "intro.md", url: "https://x.dev/intro.md", kind: "markdown" as const, raw: "[s](/%2F) [r](/)" },
  ];
  expect(documentLinks(docs).links).toEqual([{ from: "intro.md", to: "%2F" }, { from: "intro.md", to: "index.html" }]);
});

test("link extraction stays linear on hostile input", () => {
  const cases: [string, string, "markdown" | "html"][] = [
    ["blank lines", "   \n".repeat(100_000), "markdown"],
    ["open brackets", "[".repeat(200_000), "markdown"],
    ["unclosed fences", "```\n".repeat(1) + "x\n".repeat(100_000), "markdown"],
    ["unclosed script", "<script ".repeat(40_000), "html"],
    ["unclosed nav", "<nav ".repeat(40_000), "html"],
    ["unclosed comments", "<!--<title ".repeat(40_000), "html"],
    ["nested chrome", "<nav><aside>".repeat(40_000) + "</nav>".repeat(40_000), "html"],
    ["broken links", '[a](\n[b]:\n[c](x "'.repeat(40_000), "markdown"],
    ["indented fences", "  ```\n".repeat(100_000), "markdown"],
    ["growing fences", Array.from({ length: 100_000 }, (_, i) => "`".repeat(3 + (i % 50))).join("\n"), "markdown"],
    ["quoted attributes", '<a x="y" '.repeat(40_000) + ">", "html"],
    ["unclosed quotes", '<a x="'.repeat(40_000), "html"],
    ["slash runs", `[a](x${"/".repeat(100_000)}y)`, "markdown"],
    ["unended script end tags", "<script>" + "</script ".repeat(40_000), "html"],
    ["unended title end tags", "<title>" + "</title\n".repeat(40_000), "html"],
    ["unended style end tags", "<style>" + "</style/".repeat(40_000), "html"],
    ["labels across CR lines", "\r[a".repeat(100_000), "markdown"],
    ["titles across CR lines", '[a](x "\r'.repeat(40_000), "markdown"],
    ["labels across LS lines", "\u2028[a".repeat(100_000), "markdown"],
    ["labels without targets", "\r[a]:".repeat(100_000), "markdown"],
    ["labels sharing one end", "\r[".repeat(100_000) + "]:" + " ".repeat(100_000), "markdown"],
    ["many reference definitions", "[a]:b\n".repeat(700_000), "markdown"],
    ["image marks in link text", "[!".repeat(100_000) + "](x", "markdown"],
    ["unclosed CDATA", "<svg>" + "<![CDATA[".repeat(40_000), "html"],
    ["escaped scripts", "<script>" + "<!--<script>".repeat(40_000), "html"],
    ["escaped scripts never closed", "<script><!--<script>".repeat(40_000) + "</script>", "html"],
    ["SVG styles with open CDATA", "<svg>" + "<style><![CDATA[".repeat(40_000), "html"],
    ["bogus comments", "<?".repeat(40_000) + "<!x".repeat(40_000), "html"],
    ["parentheses in destinations", "[](x".repeat(100_000), "markdown"],
    ["destinations sharing one end", "[a](x(".repeat(100_000) + ")", "markdown"],
    ["nested SVG", "<svg><g>".repeat(40_000) + "</svg>".repeat(40_000), "html"],
    ["SVG integration points", "<svg><desc>".repeat(40_000) + "<p>", "html"],
  ];
  const r = new LinkResolver([{ path: "a.md", url: null }]);
  for (const [name, raw, kind] of cases) {
    const t = performance.now();
    extractHrefs(raw, kind);
    if (kind === "markdown") rewriteLinksForGraph({ path: "a.md", url: null }, raw, r, (p) => p);
    expect({ name, slow: performance.now() - t > 500 }).toEqual({ name, slow: false });
  }
});

test("a Markdown destination with parentheses points at its document only", () => {
  const r = new LinkResolver([{ path: "a.md", url: null }, { path: "b.md", url: null }, { path: "init.md", url: null }]);
  const doc = { path: "a.md", url: null };
  expect(rewriteLinksForGraph(doc, "See [bar](b.md#bar(int)) and [init(_:)](init(_:)).", r, (p) => `staged/${p}`)).toBe("See [bar](staged/b.md)) and [init(_:)](init(_:)).");
});

test("Markdown links to snapshot documents point at staged names for the graph model", () => {
  const r = new LinkResolver([{ path: "a.md", url: null }, { path: "b.md", url: null }]);
  const out = rewriteLinksForGraph({ path: "a.md", url: null }, "See [B](./b.md), [web](https://e.org) and ![img](./b.md).", r, stagedName);
  expect(out).toBe(`See [B](${stagedName("b.md")}), [web](https://e.org) and ![img](./b.md).`);
});

function setup(files: Record<string, string>) {
  const embed = Bun.serve({
    port: 0,
    async fetch(req) {
      const { input } = (await req.json()) as { input: string[] };
      return Response.json({ embeddings: input.map((t) => [t.length, 1, 2, 3]) });
    },
  });
  const d = newDocify(tempDir(), { embeddingProvider: "ollama", embeddingUrl: `http://127.0.0.1:${embed.port}`, embeddingModel: "stub", embeddingDims: 4, embeddingQueryPrefix: "", graph: { backend: "ollama", model: "fake", timeoutSeconds: 60 } });
  cleanup.push(() => {
    d.close();
    embed.stop(true);
  });
  d.addSource({ library: "lib", version: "1", kind: "local", locator: writeDocs(join(tempDir("docify-src-"), "lib"), files) });
  return d;
}

const FILES = {
  "a.mdx": '# Alpha\n\n<Card href="./b.md" title="Beta" />\n\n## Otter knob\n\nThe otterKnob setting.\n',
  "b.md": "# Beta\n\n## Beaver dam\n\nThe beaverDam option.\n",
};

test("prepare stores document nodes, links_to edges and in_document edges, and the graph model sees staged links", async () => {
  const d = setup(FILES);
  let sent: { path: string; markdown: string }[] = [];
  const runner: typeof fakeGraph = (cfg, id, docs) => {
    sent = docs;
    return fakeGraph(cfg, id, docs);
  };
  const r = await d.prepare("lib@1", { graphRunner: runner });
  expect(r.stats).toMatchObject({ graphDocumentNodes: 2, graphLinkEdges: 1 });
  const gen = r.generationId;
  const edges = d.db.query("SELECT src, dst, relation FROM graph_edges WHERE generation_id = ? AND relation IN ('links_to', 'in_document') ORDER BY relation, dst").all(gen);
  expect(edges).toEqual([
    { src: `${stagedName("a.mdx")}:0`, dst: documentNodeId("a.mdx"), relation: "in_document" },
    { src: `${stagedName("b.md")}:0`, dst: documentNodeId("b.md"), relation: "in_document" },
    { src: documentNodeId("a.mdx"), dst: documentNodeId("b.md"), relation: "links_to" },
  ]);
  // The one-line component link is gone from the normalized text, so the model never saw it.
  expect(sent.find((x) => x.path === "a.mdx")!.markdown).not.toContain("b.md");

  const view = graphView(d, "lib@1");
  const alpha = view.nodes.findIndex((n) => n.id === documentNodeId("a.mdx"));
  const beta = view.nodes.findIndex((n) => n.id === documentNodeId("b.md"));
  expect(view.nodes[alpha]).toMatchObject({ type: "document", label: "Alpha", page: "a.mdx" });
  expect(view.edges).toContainEqual({ source: Math.min(alpha, beta), target: Math.max(alpha, beta), relation: "links_to" });
});

test("a graph-only retry rebuilds the link edges from the saved raw snapshot", async () => {
  const d = setup(FILES);
  await d.prepare("lib@1", { graphRunner: async () => Promise.reject(new Error("provider down")) }).catch(() => {});
  const r = await d.prepare("lib@1", { graphOnly: true, graphRunner: fakeGraph });
  expect(r.stats).toMatchObject({ graphLinkEdges: 1 });
});

test("prepare finishes with a malformed percent escape in a link or a heading permalink", async () => {
  const d = setup({
    "a.md": "# Alpha\n\nGrowth [100%](./100%.md), see [Beta](./b.md).\n\n## Otter\n\nx\n",
    "b.md": "# Beta\n\n## Beaver\n\ny\n",
    "c.html": '<html><body><h1>Gamma</h1><h2>Growth<a class="headerlink" href="#100%">¶</a></h2><p>z</p></body></html>',
  });
  const r = await d.prepare("lib@1", { graphRunner: fakeGraph });
  expect(r.stats).toMatchObject({ graphLinkEdges: 1 });
});

test("staged links reach the graph model for plain Markdown links", async () => {
  const d = setup({ "a.md": "# Alpha\n\nSee [Beta](./b.md).\n\n## Otter\n\nx\n", "b.md": "# Beta\n\n## Beaver\n\ny\n" });
  let sent: { path: string; markdown: string }[] = [];
  await d.prepare("lib@1", { graphRunner: (cfg, id, docs) => { sent = docs; return fakeGraph(cfg, id, docs) as Promise<GraphRunResult>; } });
  expect(sent.find((x) => x.path === "a.md")!.markdown).toContain(`[Beta](${stagedName("b.md")})`);
});

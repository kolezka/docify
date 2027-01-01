import { NodeHtmlMarkdown } from "node-html-markdown";

export type DocKind = "markdown" | "mdx" | "html" | "code";

export interface NormalizedDoc {
  title: string | null;
  markdown: string;
  // True when normalized line N is raw line N, so citations can point at the raw file.
  linesMatchRaw: boolean;
  // Heading anchor by normalized line number (1-based), used for URL citations.
  anchors: Map<number, string>;
}

const ADMONITION_TAGS = ["Note", "Warning", "Tip", "Info", "Caution", "Danger", "Important", "Callout"];
const WARNING_WORDS = ["Note", "Warning", "Caution", "Danger", "Important", "Tip", "Attention", "Deprecated", "Hint", "See also"];

export function kindFromPath(path: string): DocKind | null {
  const lower = path.toLowerCase();
  if (lower.endsWith(".mdx")) return "mdx";
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return "markdown";
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "html";
  return null;
}

const codeFile = /\.(?:[cm]?[jt]sx?|pyi?|rb|rs|go|java|kt[s]?|swift|[ch](?:pp|xx)?|cc|cs|fs|scala|php|lua|sh|bash|zsh|sql|vue|svelte|css|scss|dart|exs?|erl|hs|ml|zig|m|mm|jl|r|sol|astro|pas|dpr|f90|f95|f03|f08|sv|svh|rake|mli|hrl|psm1|psd1|cu|cuh|luau|robot|lisp|razor|cshtml)$/i;
// Infrastructure repositories keep their facts in configuration, not prose.
const configFile = /\.(?:ya?ml|tf|tfvars|hcl|nomad|j2|jinja2?|tpl|tmpl|toml|ini|cfg|conf|json5?|jsonc|xml|properties|proto|graphql|rego|cue|nix|ps1|groovy|gradle)$|(?:^|\/)(?:Dockerfile|Containerfile)(?:\.[^/]+)?$|(?:^|\/)(?:Makefile|Caddyfile|Vagrantfile|Jenkinsfile|Justfile|Procfile|Tiltfile)$/i;
// Generated and large: they would crowd out real configuration within the collection limits.
const lockFile = /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|composer\.lock|[^/]+\.lock|go\.sum)$/i;

// Repository sources, and local sources with includeCode, also collect code and configuration.
export function repositoryKind(path: string): DocKind | null {
  return kindFromPath(path) ?? (lockFile.test(path) ? null : codeFile.test(path) || configFile.test(path) ? "code" : /(?:^|\/)readme$/i.test(path) ? "markdown" : null);
}

export function normalize(raw: string, kind: DocKind | "text"): NormalizedDoc {
  if (kind === "code" || kind === "text") return { title: null, markdown: raw.replace(/\r\n?/g, "\n"), linesMatchRaw: true, anchors: new Map() };
  return kind === "html" ? normalizeHtml(raw) : normalizeMarkdown(raw);
}

// Rewrites MDX components and Markdoc tags line by line, keeping the line count,
// so a normalized line range is also the raw line range.
function normalizeMarkdown(raw: string): NormalizedDoc {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let title: string | null = null;
  let inFence: string | null = null;
  let inFrontmatter = lines[0]?.trim() === "---";
  let quoteDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (inFrontmatter) {
      const m = /^title:\s*["']?(.+?)["']?\s*$/.exec(line);
      if (m) title = m[1]!;
      if (i > 0 && line.trim() === "---") inFrontmatter = false;
      out.push("");
      continue;
    }
    const fence = /^\s*(```+|~~~+)/.exec(line);
    if (inFence) {
      if (fence && fence[1]!.startsWith(inFence)) inFence = null;
      out.push(quoteDepth ? "> " + line : line);
      continue;
    }
    if (fence) {
      inFence = fence[1]!;
      out.push(quoteDepth ? "> " + line : line);
      continue;
    }
    const trimmed = line.trim();
    if (/^(import|export)\s.+/.test(trimmed) && !title && out.every((l) => l === "")) {
      out.push("");
      continue;
    }
    const open = new RegExp(`^<(${ADMONITION_TAGS.join("|")})(\\s[^>]*)?>(.*)$`).exec(trimmed);
    const markdocOpen = /^\{%\s*callout[^%]*%\}(.*)$/.exec(trimmed);
    if (open || markdocOpen) {
      const label = open ? (open[1] === "Callout" ? "Note" : open[1]!) : "Note";
      let rest = (open ? open[3] : markdocOpen![1])!.trim();
      const closesInline = new RegExp(`</(${ADMONITION_TAGS.join("|")})>$|\\{%\\s*/callout\\s*%\\}$`).exec(rest);
      if (closesInline) rest = rest.slice(0, closesInline.index).trim();
      out.push(`> **${label}:**${rest ? " " + rest : ""}`);
      if (!closesInline) quoteDepth++;
      continue;
    }
    if (new RegExp(`^</(${ADMONITION_TAGS.join("|")})>$`).test(trimmed) || /^\{%\s*\/callout\s*%\}$/.test(trimmed)) {
      quoteDepth = Math.max(0, quoteDepth - 1);
      out.push("");
      continue;
    }
    // Disclosure blocks keep their summary as bold text.
    const summary = /^<Accordion\s+title="([^"]*)"\s*>$/.exec(trimmed) ?? /^\{%\s*details\s+summary="([^"]*)"\s*%\}$/.exec(trimmed);
    if (summary) {
      out.push(`**${summary[1]}**`);
      continue;
    }
    const caption = /caption="([^"]*)"/.exec(trimmed);
    if (/^<\/?[A-Z][A-Za-z]*(\s[^>]*)?\/?>$/.test(trimmed) || /^\{%.*%\}$/.test(trimmed)) {
      out.push(caption ? `_${caption[1]}_` : "");
      continue;
    }
    out.push(quoteDepth ? (trimmed ? "> " + line : ">") : line);
  }
  if (!title) {
    const h1 = out.find((l) => /^# /.test(l));
    if (h1) title = h1.slice(2).trim();
  }
  return { title, markdown: out.join("\n"), linesMatchRaw: true, anchors: new Map() };
}

function normalizeHtml(raw: string): NormalizedDoc {
  const main =
    /<div class="body" role="main">([\s\S]*?)<div class="sphinxsidebar"/.exec(raw)?.[1] ??
    /<main[^>]*>([\s\S]*?)<\/main>/i.exec(raw)?.[1] ??
    /<article[^>]*>([\s\S]*?)<\/article>/i.exec(raw)?.[1] ??
    /<body[^>]*>([\s\S]*?)<\/body>/i.exec(raw)?.[1] ??
    raw;
  // The converter loses fences on highlighted <pre> blocks, so code is swapped for
  // placeholders and restored as fenced blocks after conversion.
  const codeBlocks: string[] = [];
  const cleaned = main
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<nav[\s\S]*?<\/nav>/gi, "")
    .replace(/(?:<div class="highlight-([\w+-]+)[^"]*">\s*<div class="highlight">\s*)?<pre[^>]*>([\s\S]*?)<\/pre>(?:\s*<\/div>\s*<\/div>)?/gi, (_m, lang: string | undefined, body: string) => {
      const code = decodeEntities(body.replace(/<[^>]+>/g, "")).replace(/\n+$/, "");
      const fenceLang = lang && !["default", "none", "text"].includes(lang) ? lang.replace(/^python3$/, "python") : "";
      codeBlocks.push("```" + fenceLang + "\n" + code + "\n```");
      return `<p>DOCIFYCODEBLOCK${codeBlocks.length - 1}</p>`;
    });
  const md = NodeHtmlMarkdown.translate(cleaned, { codeFence: "```", keepDataImages: false }).replace(
    /^DOCIFYCODEBLOCK(\d+)$/gm,
    (_m, i: string) => codeBlocks[Number(i)]!,
  );
  const anchors = new Map<number, string>();
  const out: string[] = [];
  const lines = md.split("\n");
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    if (/^```/.test(line)) inFence = !inFence;
    if (inFence || /^```/.test(line)) {
      out.push(line);
      continue;
    }
    const heading = /^(#{1,6} .*?)\[¶\]\(#([^ )]+)[^)]*\)\s*$/.exec(line);
    if (heading) {
      line = heading[1]!.trimEnd();
      anchors.set(out.length + 1, decodeAnchor(heading[2]!));
    }
    // Sphinx renders admonition titles as a lone word paragraph; turn the block into a quote.
    if (WARNING_WORDS.includes(line.trim()) && lines[i + 1]?.trim() === "") {
      out.push(`> **${line.trim()}:**`);
      out.push(">");
      i += 2;
      while (i < lines.length && lines[i]!.trim() !== "") out.push("> " + lines[i++]);
      out.push("");
      continue;
    }
    // The converter escapes underscores in identifiers (pbkdf2\_hmac), which breaks symbol search.
    out.push(line.replace(/\[¶\]\(#[^)]*\)/g, "").replace(/\\_/g, "_"));
  }
  const title = out.find((l) => /^# /.test(l))?.slice(2).trim() ?? /<title>([^<]*)<\/title>/i.exec(raw)?.[1]?.trim() ?? null;
  return { title, markdown: out.join("\n"), linesMatchRaw: false, anchors };
}

// A permalink such as "#100%" is no valid escape; the anchor keeps its raw text instead of failing
// the whole prepare.
function decodeAnchor(anchor: string): string {
  try {
    return decodeURIComponent(anchor);
  } catch {
    return anchor;
  }
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

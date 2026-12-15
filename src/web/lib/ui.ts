import { tv, type VariantProps } from "tailwind-variants";

// Class merging for components that take a `class` prop: the caller's classes win.
export { twMerge as cn } from "tailwind-merge";

// shadcn-style variants over the tokens in app.css; the rules are in .design/design-system.md.

// One filled primary button per area; everything else outline. Destructive actions use the danger outline.
export const buttonVariants = tv({
  base: "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none",
  variants: {
    variant: {
      default: "bg-primary text-primary-foreground hover:bg-primary/90",
      outline: "border border-border bg-background text-foreground hover:bg-muted",
      danger: "border border-bad/35 bg-background text-bad hover:bg-bad/10",
      ghost: "text-foreground hover:bg-muted",
      // Icon-only toolbar buttons; their label is aria-label.
      icon: "text-muted-foreground hover:bg-muted hover:text-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground",
      link: "h-auto px-0 text-primary underline-offset-2 hover:underline",
    },
    size: {
      default: "h-8 px-3 text-[13px]",
      sm: "h-7 px-2.5 text-[13px]",
      lg: "h-9 px-3.5 text-[14px]",
      icon: "size-8 px-0",
      "icon-sm": "size-7 px-0",
      "icon-xs": "size-6 rounded-md px-0",
    },
  },
  defaultVariants: { variant: "outline", size: "default" },
});
export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>["variant"]>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>["size"]>;

// Older call sites name intents; these map onto the variants above.
const INTENTS = { primary: "default", secondary: "outline", accent: "outline", danger: "danger", confirm: "danger", ghost: "ghost", link: "link" } as const;
const SIZES = { xs: "sm", sm: "default", md: "default" } as const;
export function button(opts: { intent?: keyof typeof INTENTS; size?: keyof typeof SIZES; class?: string } = {}): string {
  return buttonVariants({ variant: INTENTS[opts.intent ?? "secondary"], size: SIZES[opts.size ?? "sm"], class: opts.class });
}

// The source page's preparation control: a primary button joined to its menu chevron, as a pull-down button.
export const capsuleButton = tv({
  base: "inline-flex h-8 min-w-8 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-[13px] font-medium whitespace-nowrap text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
});
// The same shape as an outline button, for Pause and Cancel while a source prepares.
export const capsuleOutline =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-3 text-[13px] font-medium whitespace-nowrap hover:bg-muted disabled:pointer-events-none disabled:opacity-50";

export const input = tv({
  base: "h-8 w-full min-w-0 rounded-md border border-input bg-background px-2.5 text-[13px] text-foreground transition-colors placeholder:text-muted-foreground focus:border-ring focus:ring-[3px] focus:ring-ring/20 focus:outline-none disabled:opacity-60",
  variants: {
    mono: { true: "font-mono" },
    invalid: { true: "border-bad focus:border-bad focus:ring-bad/20" },
  },
});

export const textArea = tv({
  base: "block w-full min-w-0 resize-y rounded-md border border-input bg-background px-2.5 py-2 font-mono text-[13px] leading-[1.5] text-foreground transition-colors placeholder:font-sans placeholder:text-muted-foreground focus:border-ring focus:ring-[3px] focus:ring-ring/20 focus:outline-none disabled:opacity-60",
  variants: {
    invalid: { true: "border-bad focus:border-bad focus:ring-bad/20" },
  },
});

// A native select styled as an outline control, for the few places a listbox popover would be too much.
export const popup = tv({
  base: "h-8 w-auto min-w-0 rounded-md border border-input bg-background py-0 pr-7 pl-2.5 text-[13px] text-foreground focus:border-ring focus:ring-[3px] focus:ring-ring/20 focus:outline-none disabled:opacity-60",
});

// Menus and popovers: card background, hairline, the menu shadow.
export const menuSurface = "z-50 max-h-[60vh] min-w-[200px] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-menu outline-none";
export const menuItem =
  "relative flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left text-[13px] outline-none select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-muted [&_svg]:size-4";

// Grouped settings: a card of rows, each label leading and control trailing.
export const card = "rounded-xl border border-border bg-card";
export const cardRow = "flex items-center gap-4 border-t border-border px-4 py-3 first:border-t-0";
export const sectionHint = "mt-1.5 px-1 text-[12px] leading-4 text-muted-foreground";
export const footnote = "text-[12px] leading-4 text-muted-foreground";
export const kbd = "font-mono text-[12px] text-muted-foreground";

// Status: a dot plus a word, never colour alone.
export type ChipTone = "ok" | "active" | "warn" | "bad" | "neutral";
export const TONE_BADGE: Record<ChipTone, string> = {
  ok: "border-ok/30 bg-ok/10 text-ok",
  active: "border-busy/30 bg-busy/10 text-busy",
  warn: "border-warn/30 bg-warn/10 text-warn",
  bad: "border-bad/30 bg-bad/10 text-bad",
  neutral: "border-border bg-muted text-muted-foreground",
};
export const TONE_DOT: Record<ChipTone, string> = {
  ok: "bg-ok",
  active: "bg-busy motion-safe:animate-pulse",
  warn: "bg-warn",
  bad: "bg-bad",
  neutral: "bg-muted-foreground",
};

// Notes: an alert box with a symbol, so warnings and errors are not told apart by colour alone.
export const notice = tv({
  base: "flex gap-2 rounded-lg border p-3 text-[13px] leading-[1.45]",
  variants: {
    tone: {
      info: "border-busy/30 bg-busy/10 text-busy",
      warn: "border-warn/30 bg-warn/10 text-warn",
      bad: "border-bad/30 bg-bad/10 text-bad",
      ok: "border-ok/30 bg-ok/10 text-ok",
      neutral: "border-border bg-muted text-foreground",
    },
  },
  defaultVariants: { tone: "info" },
});

// One pattern per line; blank lines are dropped.
export const patternLines = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter(Boolean);

export const PATTERN_FIELDS = ["ignore", "graphIgnore"] as const;
export type PatternField = (typeof PATTERN_FIELDS)[number];
export const isPatternField = (field: string | null): field is PatternField => (PATTERN_FIELDS as readonly string[]).includes(field ?? "");
// The server names the option first ("ignore: ..."); beside the field that name is noise.
export const patternError = (message: string): string => message.replace(/^(?:ignore|graphIgnore): /, "");

export function sourceTone(state: string): ChipTone {
  if (state === "ready") return "ok";
  if (state === "preparing") return "active";
  if (state === "stale" || state === "not_indexed") return "warn";
  if (state === "failed") return "bad";
  return "neutral";
}

export function sourceStateLabel(state: string): string {
  return { ready: "Ready", stale: "Last update stopped", preparing: "Preparing", failed: "Failed", not_indexed: "Not prepared" }[state] ?? state;
}

export function searchTone(status: string): ChipTone {
  if (status === "ok") return "ok";
  if (status === "weak_match") return "warn";
  if (status === "update_failed") return "bad";
  return "neutral";
}

// Readable wording for API statuses; the API names stay unchanged.
export function searchStatusLabel(status: string): string {
  return (
    {
      ok: "Good match",
      weak_match: "Weak match",
      no_match: "No match",
      not_indexed: "Not prepared",
      version_unavailable: "Version unavailable",
      source_unknown: "Unknown source",
      update_failed: "Update failed",
    }[status] ?? status
  );
}

export const nf = (n: number): string => n.toLocaleString("en-US");
export const plural = (n: number, one: string, many = `${one}s`): string => `${nf(n)} ${n === 1 ? one : many}`;

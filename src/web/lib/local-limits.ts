// Per-folder document and size limits: what the forms show, check and send. Blank inherits the global setting, 0 means no limit.

export const LIMIT_KEYS = ["maxDocuments", "maxTotalMb"] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export type LimitDraft = Record<LimitKey, string>;
export type LocalLimitsView = { maxDocuments?: number | null; maxTotalMb?: number | null };

// Same bounds as the server (LOCAL_LIMIT_MAX in src/core/docify.ts).
const MAX: Record<LimitKey, number> = { maxDocuments: Number.MAX_SAFE_INTEGER, maxTotalMb: Math.floor(Number.MAX_SAFE_INTEGER / 1_000_000) };
const SETTING_KEY: Record<"localMaxDocuments" | "localMaxTotalMb", LimitKey> = { localMaxDocuments: "maxDocuments", localMaxTotalMb: "maxTotalMb" };

const RANGE = "Enter a whole number, 0 for no limit";

function parse(key: LimitKey, text: string): number | null | "invalid" {
  const t = text.trim();
  if (t === "") return null;
  if (!/^\d+$/.test(t)) return "invalid";
  const n = Number(t);
  return Number.isSafeInteger(n) && n <= MAX[key] ? n : "invalid";
}

export function draftOf(limits: LocalLimitsView | null | undefined): LimitDraft {
  const text = (v: number | null | undefined) => (typeof v === "number" ? String(v) : "");
  return { maxDocuments: text(limits?.maxDocuments), maxTotalMb: text(limits?.maxTotalMb) };
}

export function limitDraftErrors(draft: LimitDraft): Partial<Record<LimitKey, string>> {
  const out: Partial<Record<LimitKey, string>> = {};
  for (const key of LIMIT_KEYS) if (parse(key, draft[key]) === "invalid") out[key] = RANGE;
  return out;
}

// POST body: only the filled fields; nothing at all when both inherit.
export function addLimitsBody(draft: LimitDraft): LocalLimitsView | undefined {
  const out: LocalLimitsView = {};
  for (const key of LIMIT_KEYS) {
    const v = parse(key, draft[key]);
    if (typeof v === "number") out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

// PATCH body: changed fields only, null where an override was cleared.
export function limitPatchBody(saved: LocalLimitsView | null | undefined, draft: LimitDraft): LocalLimitsView | undefined {
  const out: LocalLimitsView = {};
  for (const key of LIMIT_KEYS) {
    const v = parse(key, draft[key]);
    if (v === "invalid") continue;
    const before = typeof saved?.[key] === "number" ? saved[key] : null;
    if (v !== before) out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

export function limitText(key: LimitKey, value: number): string {
  if (value === 0) return "No limit";
  const n = value.toLocaleString("en-US");
  return key === "maxTotalMb" ? `${n} MB` : `${n} ${value === 1 ? "document" : "documents"}`;
}

export function settingLimitError(key: keyof typeof SETTING_KEY, value: unknown): string | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX[SETTING_KEY[key]] ? null : RANGE.toLowerCase();
}

// "localLimits.maxTotalMb" names its field; a bare "localLimits" error is shown at the first one.
export function limitFieldOf(field: string | null | undefined): LimitKey | null {
  if (!field?.startsWith("localLimits")) return null;
  const key = field.slice("localLimits.".length);
  return (LIMIT_KEYS as readonly string[]).includes(key) ? (key as LimitKey) : "maxDocuments";
}

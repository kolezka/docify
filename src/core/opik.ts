// Optional export of model calls to Opik over OTLP/HTTP JSON. Off unless DOCIFY_OPIK_URL is set.
// A trace never delays or fails the call it describes.

const EXPORT_TIMEOUT_MS = 5000;

export interface ModelCall {
  operation: "chat" | "embeddings";
  model: string;
  input: unknown;
  metadata?: Record<string, string | number>;
}

export interface ModelResult {
  output?: unknown;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
  error?: string;
}

let warned = false;
const inFlight = new Set<Promise<void>>();

function hexId(bytes: number): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString("hex");
}

function attribute(key: string, value: unknown) {
  if (typeof value === "number") return { key, value: { intValue: String(Math.round(value)) } };
  return { key, value: { stringValue: typeof value === "string" ? value : JSON.stringify(value) } };
}

const nanos = (ms: number) => `${Math.round(ms * 1000)}000`;

/** Starts one model call; the returned function ends it and sends it in the background. */
export function traceModelCall(call: ModelCall): (result: ModelResult) => void {
  const base = process.env.DOCIFY_OPIK_URL?.trim().replace(/\/+$/, "");
  if (!base) return () => {};
  const project = process.env.DOCIFY_OPIK_PROJECT?.trim() || "docify";
  const start = performance.timeOrigin + performance.now();
  let ended = false;
  return (result) => {
    if (ended) return;
    ended = true;
    const { prompt_tokens: input, completion_tokens: output } = result.usage ?? {};
    const attributes = [
      attribute("opik.span_type", "llm"),
      attribute("gen_ai.operation.name", call.operation),
      attribute("gen_ai.request.model", call.model),
      attribute("gen_ai.prompt", call.input),
      ...(result.output === undefined ? [] : [attribute("gen_ai.completion", result.output)]),
      ...(typeof input === "number" ? [attribute("gen_ai.usage.input_tokens", input)] : []),
      ...(typeof output === "number" ? [attribute("gen_ai.usage.output_tokens", output)] : []),
      ...Object.entries(call.metadata ?? {}).map(([key, value]) => attribute(`docify.${key}`, value)),
    ];
    const body = { resourceSpans: [{
      resource: { attributes: [attribute("service.name", "docify"), attribute("opik.project_name", project)] },
      scopeSpans: [{ scope: { name: "docify" }, spans: [{
        traceId: hexId(16), spanId: hexId(8), name: `docify.${call.operation}`, kind: 3,
        startTimeUnixNano: nanos(start), endTimeUnixNano: nanos(performance.timeOrigin + performance.now()),
        attributes, status: result.error ? { code: 2, message: result.error } : { code: 1 },
      }] }],
    }] };
    const sent = send(base, body).finally(() => inFlight.delete(sent));
    inFlight.add(sent);
  };
}

async function send(base: string, body: unknown): Promise<void> {
  try {
    const res = await fetch(`${base}/api/v1/private/otel/v1/traces`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Comet-Workspace": "default" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(EXPORT_TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    if (warned) return;
    warned = true;
    console.error(`docify: Opik export failed (${String(err).slice(0, 120)}); later failures are not logged`);
  }
}

/** Waits for exports already started. Each one is bounded by EXPORT_TIMEOUT_MS. */
export async function flushTraces(): Promise<void> {
  await Promise.all(inFlight);
}

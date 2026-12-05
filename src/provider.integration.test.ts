import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import type { AssistantMessage, Model } from "@earendil-works/pi-ai/compat";
import { wrapStreamSimple } from "./provider.ts";

const model: Model<"openai-completions"> = {
  id: "gpt-6.2-sol", name: "GPT-6.2 Sol", api: "openai-completions", provider: "letaicode-codex",
  baseUrl: "https://callyouai.com/codex/v1", reasoning: true, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1000, maxTokens: 100, compat: { supportsUsageInStreaming: true },
} as unknown as Model<"openai-completions">;

function fetchReturning(sse: string): typeof globalThis.fetch {
  const body = new ReadableStream<Uint8Array>({
    start(c) { c.enqueue(new TextEncoder().encode(sse)); c.close(); },
  });
  return (async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })) as unknown as typeof globalThis.fetch;
}

async function run(fixture: string): Promise<AssistantMessage> {
  const sse = readFileSync(new URL(`../test/fixtures/${fixture}`, import.meta.url), "utf8");
  const wrapped = wrapStreamSimple(openAICompletionsApi().streamSimple);
  const stream = wrapped(model, { messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never, { apiKey: "test", fetch: fetchReturning(sse) } as never);
  for await (const _ of stream) { /* drain */ }
  return stream.result();
}

test("A12a leak fixture: tag stripped, nothing else lost", async () => {
  const msg = await run("leak.sse");
  const text = (msg.content.find((c) => c.type === "text") as any).text;
  assert.equal(text, " done");
});

test("A12b clean fixture: byte-for-byte identical", async () => {
  const msg = await run("clean.sse");
  const text = (msg.content.find((c) => c.type === "text") as any).text;
  assert.equal(text, "done");
});

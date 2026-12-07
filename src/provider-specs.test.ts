import { test } from "node:test";
import assert from "node:assert/strict";
import { buildProviderSpecs, BROWSER_UA } from "./catalog.ts";

const BASE_ENV = { LETAICODE_RELAY_PORT: "18081" } as Record<string, string | undefined>;

test("A4: CLAUDECODE spec uses anthropic-messages, /claude relay base, direct base without /v1", () => {
  const claude = buildProviderSpecs(BASE_ENV).find((s) => s.keyType === "CLAUDECODE")!;
  assert.equal(claude.id, "letaicode-claude");
  assert.equal(claude.transport, "anthropic");
  assert.equal(claude.api, "anthropic-messages");
  assert.equal(claude.relayBaseUrl, "http://127.0.0.1:18081/claude");
  assert.equal(claude.directBaseUrl, "https://callyouai.com/claude");
  assert.ok(!claude.directBaseUrl.endsWith("/v1"));
});

test("A4: CODEX / GEMINI / GUOMO stay on openai-completions with /codex bases and no /claude", () => {
  for (const keyType of ["CODEX", "GEMINI", "GUOMO"] as const) {
    const s = buildProviderSpecs(BASE_ENV).find((x) => x.keyType === keyType)!;
    assert.equal(s.transport, "openai-chat");
    assert.equal(s.api, "openai-completions");
    assert.equal(s.relayBaseUrl, "http://127.0.0.1:18081");
    assert.equal(s.directBaseUrl, "https://callyouai.com/codex");
    assert.ok(!s.directBaseUrl.includes("/claude"));
  }
});

test("A4: LETAICODE_CLAUDE_UPSTREAM override is honoured and trailing slashes trimmed", () => {
  const claude = buildProviderSpecs({ ...BASE_ENV, LETAICODE_CLAUDE_UPSTREAM: "https://proxy.example.com/anthropic/" })
    .find((s) => s.keyType === "CLAUDECODE")!;
  assert.equal(claude.directBaseUrl, "https://proxy.example.com/anthropic");
});

test("A4: LETAICODE_UPSTREAM override does not leak into the Claude spec", () => {
  const specs = buildProviderSpecs({ ...BASE_ENV, LETAICODE_UPSTREAM: "https://proxy.example.com/openai" });
  assert.equal(specs.find((s) => s.keyType === "CODEX")!.directBaseUrl, "https://proxy.example.com/openai");
  assert.equal(specs.find((s) => s.keyType === "CLAUDECODE")!.directBaseUrl, "https://callyouai.com/claude");
});

test("A5: streamSimple is present on openai-chat specs and absent from the anthropic spec", () => {
  const specs = buildProviderSpecs(BASE_ENV);
  const claude = specs.find((s) => s.keyType === "CLAUDECODE")!;
  assert.equal("streamSimple" in claude, false);
  for (const s of specs.filter((x) => x.transport === "openai-chat")) {
    assert.equal(typeof s.streamSimple, "function");
  }
});

test("Review-Focus 4: a non-numeric LETAICODE_RELAY_PORT does not throw and yields NaN in the relay URL", () => {
  const claude = buildProviderSpecs({ ...BASE_ENV, LETAICODE_RELAY_PORT: "abc" }).find((s) => s.keyType === "CLAUDECODE")!;
  assert.ok(claude.relayBaseUrl.includes("NaN"));
});

test("Review-Focus 5: direct mode attaches the browser User-Agent to all four specs; relay mode attaches none", () => {
  const direct = buildProviderSpecs({ ...BASE_ENV, LETAICODE_DIRECT: "1" });
  assert.equal(direct.length, 4);
  for (const s of direct) assert.deepEqual(s.headers, { "User-Agent": BROWSER_UA }, s.id);
  for (const s of buildProviderSpecs(BASE_ENV)) assert.equal(s.headers, undefined, s.id);
});

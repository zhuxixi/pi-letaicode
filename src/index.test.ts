import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultCatalogCachePath, readCachedCatalog, writeCachedCatalog } from "./catalog-cache.ts";

// Keep existing module-load setup for the direct-mode registration seam test.
process.env.LETAICODE_OFFLINE = "1";
process.env.LETAICODE_DIRECT = "1";
delete process.env.LETAICODE_RELAY_PORT;
delete process.env.LETAICODE_UPSTREAM;
delete process.env.LETAICODE_CLAUDE_UPSTREAM;

const { default: register } = await import("./index.ts");

type Registration = { id: string; cfg: Record<string, unknown> };
type RefreshFn = (context?: { allowNetwork?: boolean; force?: boolean; signal?: AbortSignal }) => Promise<Array<{ id: string }>>;

function createMockPi() {
  const calls: Registration[] = [];
  const handlers = new Map<string, Array<(...args: unknown[]) => unknown>>();
  const pi = {
    registerProvider: (id: string, cfg: Record<string, unknown>) => { calls.push({ id, cfg }); },
    on: (event: string, fn: (...args: unknown[]) => unknown) => {
      const list = handlers.get(event) ?? [];
      list.push(fn);
      handlers.set(event, list);
    },
    registerCommand: () => {},
  };
  return { calls, handlers, pi };
}

test("registration seam (direct mode): UA lives under headers, never as a top-level key", async () => {
  const { calls, pi } = createMockPi();
  await register(pi as never);
  assert.equal(calls.length, 4);
  for (const { id, cfg } of calls) {
    const headers = cfg.headers as Record<string, string> | undefined;
    assert.ok(headers && headers["User-Agent"]?.startsWith("Mozilla/5.0"), `${id}: missing headers["User-Agent"]`);
    assert.equal("User-Agent" in cfg, false, `${id}: top-level User-Agent leaked`);
  }
  const claude = calls.find((c) => c.id === "letaicode-claude")!.cfg;
  assert.equal(claude.api, "anthropic-messages");
  assert.equal(claude.baseUrl, "https://callyouai.com/claude");
  assert.equal("streamSimple" in claude, false);
  for (const c of calls.filter((x) => x.id !== "letaicode-claude")) {
    assert.equal(c.cfg.api, "openai-completions");
    assert.equal(typeof c.cfg.streamSimple, "function");
  }
});

test("startup is synchronous and allowNetwork=false / fresh cache never hit network; forced refresh deduplicates", async () => {
  const agentDir = mkdtempSync(join(tmpdir(), "pi-letaicode-index-"));
  const prevOffline = process.env.LETAICODE_OFFLINE;
  const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
  const prevTtl = process.env.LETAICODE_CATALOG_TTL_MS;
  const prevFetch = globalThis.fetch;

  let fetchCount = 0;
  globalThis.fetch = (async () => {
    fetchCount += 1;
    await new Promise((r) => setTimeout(r, 20));
    return new Response(
      JSON.stringify({
        success: true,
        data: {
          groups: [
            {
              models: [
                { modelId: "claude-opus-9", keyType: "CLAUDECODE", inputUsdPerMTokens: 5, outputUsdPerMTokens: 25, supportsImages: true },
                { modelId: "gpt-7-sol", keyType: "CODEX", inputUsdPerMTokens: 2, outputUsdPerMTokens: 10, supportsImages: true },
                { modelId: "gemini-5-pro", keyType: "GEMINI", inputUsdPerMTokens: 2, outputUsdPerMTokens: 10, supportsImages: true },
                { modelId: "deepseek-v5", keyType: "GUOMO", inputUsdPerMTokens: 1, outputUsdPerMTokens: 4, supportsImages: true },
              ],
            },
          ],
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    delete process.env.LETAICODE_OFFLINE;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    delete process.env.LETAICODE_CATALOG_TTL_MS;

    const { calls, handlers, pi } = createMockPi();
    const ret = register(pi as never);

    // Must register synchronously without returning a Promise or touching fetch.
    assert.equal(ret, undefined);
    assert.equal(calls.length, 4);
    assert.equal(fetchCount, 0);

    // Offline initialization refresh (allowNetwork: false) must not trigger network I/O.
    const signal = new AbortController().signal;
    for (const { cfg } of calls) {
      const models = await (cfg.refreshModels as RefreshFn)({ allowNetwork: false, signal });
      assert.ok(models.length > 0);
    }
    assert.equal(fetchCount, 0);

    // When a fresh disk cache exists, allowNetwork: true without force must not hit network.
    const cachePath = defaultCatalogCachePath({ PI_CODING_AGENT_DIR: agentDir });
    writeCachedCatalog(
      [{ modelId: "claude-cached-1", keyType: "CLAUDECODE", inputPrice: 1, outputPrice: 2, supportsImages: true }],
      cachePath,
    );
    const claudeRefresh = calls.find((c) => c.id === "letaicode-claude")!.cfg.refreshModels as RefreshFn;
    const fromCache = await claudeRefresh({ allowNetwork: true, signal });
    assert.deepEqual(fromCache.map((m) => m.id), ["claude-cached-1"]);
    assert.equal(fetchCount, 0);

    // Concurrent forced refresh across all 4 providers must deduplicate into one fetch and update disk cache.
    const refreshed = await Promise.all(
      calls.map(({ cfg }) => (cfg.refreshModels as RefreshFn)({ allowNetwork: true, force: true, signal })),
    );
    assert.equal(fetchCount, 1);
    assert.deepEqual(refreshed[0].map((m) => m.id), ["claude-opus-9"]);
    const persisted = readCachedCatalog(cachePath);
    assert.ok(persisted);
    assert.equal(persisted.models.length, 4);

    // Trigger session_start with an expired cache, then immediately shut down; no fetch should fire.
    writeCachedCatalog(persisted.models, cachePath, 1);
    for (const fn of handlers.get("session_start") ?? []) fn();
    for (const fn of handlers.get("session_shutdown") ?? []) fn();
    assert.equal(fetchCount, 1);
  } finally {
    globalThis.fetch = prevFetch;
    if (prevOffline === undefined) delete process.env.LETAICODE_OFFLINE;
    else process.env.LETAICODE_OFFLINE = prevOffline;
    if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevTtl === undefined) delete process.env.LETAICODE_CATALOG_TTL_MS;
    else process.env.LETAICODE_CATALOG_TTL_MS = prevTtl;
    rmSync(agentDir, { recursive: true, force: true });
  }
});

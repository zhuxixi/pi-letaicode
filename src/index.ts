/**
 * pi-letaicode — LetAiCode (letaicode.cn) provider extension.
 *
 * Registers four providers (one per LetAiCode key type). Three speak the
 * OpenAI Chat Completions format against the site's /codex base; the Claude
 * provider speaks Anthropic Messages against /claude, because the gateway
 * requires Anthropic-native adaptive thinking for Claude models:
 *
 *   letaicode-claude  CLAUDECODE key   Claude Opus/Fable/Sonnet/Haiku family   (anthropic-messages,  /claude)
 *   letaicode-codex   CODEX key        GPT-6.x / GPT-5.6 family + image models  (openai-completions, /codex)
 *   letaicode-gemini  GEMINI key       Gemini 4/3.x family                      (openai-completions, /codex)
 *   letaicode-guomo   GUOMO key        DeepSeek / Kimi / GLM / MiniMax / Qwen / Hunyuan (openai-completions, /codex)
 *
 * Model catalog: registered synchronously at startup from the on-disk cache
 * (~/.pi/agent/cache/pi-letaicode-catalog.json) or STATIC_CATALOG so startup
 * never blocks on the network. When the cache is missing or stale (default TTL
 * 6 h, override with LETAICODE_CATALOG_TTL_MS), a background refresh updates
 * the cache and re-registers providers after session start. Explicit model
 * refreshes honor Pi's allowNetwork / force flags and deduplicate across the
 * four providers.
 *
 * Relay: the gateway's Cloudflare WAF blocks Python TLS fingerprints on the
 * API routes; curl passes. A bundled curl-based relay is started lazily on
 * the first request of a session (default port 18081) and routes /claude/*
 * to a second upstream. Set LETAICODE_DIRECT=1 to point at the gateway
 * directly instead.
 *
 * Upstream defaults to https://callyouai.com/codex (and …/claude for the
 * Claude provider) — letaicode.cn is DNS-poisoned and connection-blocked on
 * many mainland-China networks, while callyouai.com serves the same gateway.
 * Override with LETAICODE_UPSTREAM / LETAICODE_CLAUDE_UPSTREAM.
 *
 * Keys: store them per provider via `pi auth login` or the /login command.
 */
import type { ExtensionAPI, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import {
  buildModels,
  buildProviderSpecs,
  fetchCatalog,
  STATIC_CATALOG,
  type CatalogModel,
} from "./catalog.ts";
import {
  defaultCatalogCachePath,
  isCatalogCacheFresh,
  parseCatalogCacheTtlMs,
  readCachedCatalog,
  shouldFetchCatalog,
  writeCachedCatalog,
} from "./catalog-cache.ts";
import { ensureRelay, findRelayScript, probeRelay, setRelayEnv, stopRelay } from "./relay.ts";

const BG_REFRESH_DELAY_MS = 1000;

interface InFlightFetch {
  controller: AbortController;
  promise: Promise<CatalogModel[] | null>;
  waiters: number;
  done: boolean;
}

export default function (pi: ExtensionAPI) {
  const direct = process.env.LETAICODE_DIRECT === "1";
  const offline = process.env.LETAICODE_OFFLINE === "1";
  const port = Number(process.env.LETAICODE_RELAY_PORT ?? "18081");
  const relayUrl = `http://127.0.0.1:${port}`;
  const catalogTtlMs = parseCatalogCacheTtlMs(process.env.LETAICODE_CATALOG_TTL_MS);
  const cachePath = defaultCatalogCachePath(process.env);

  const cached = readCachedCatalog(cachePath);
  let currentCatalog: CatalogModel[] = cached && cached.models.length > 0 ? cached.models : STATIC_CATALOG;
  const specs = buildProviderSpecs(process.env);

  let shuttingDown = false;
  const shutdownController = new AbortController();
  let inFlight: InFlightFetch | null = null;

  const fetchCatalogShared = (signal?: AbortSignal): Promise<CatalogModel[] | null> => {
    if (offline || shuttingDown || signal?.aborted) return Promise.resolve(null);
    if (!inFlight) {
      const controller = new AbortController();
      const combined = AbortSignal.any([controller.signal, shutdownController.signal]);
      const entry: InFlightFetch = {
        controller,
        waiters: 0,
        done: false,
        promise: fetchCatalog(combined)
          .then((fresh) => {
            if (!shuttingDown && fresh && fresh.length > 0) {
              currentCatalog = fresh;
              writeCachedCatalog(fresh, cachePath);
            }
            return fresh;
          })
          .catch(() => null)
          .finally(() => {
            entry.done = true;
            if (inFlight === entry) inFlight = null;
          }),
      };
      inFlight = entry;
    }

    const entry = inFlight;
    entry.waiters += 1;
    let settled = false;
    const releaseWaiter = () => {
      if (settled) return;
      settled = true;
      entry.waiters -= 1;
      if (!entry.done && entry.waiters <= 0) entry.controller.abort();
    };

    if (!signal) {
      return entry.promise.finally(releaseWaiter);
    }

    return new Promise<CatalogModel[] | null>((resolve) => {
      const onAbort = () => {
        releaseWaiter();
        resolve(null);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      void entry.promise.then((res) => {
        signal.removeEventListener("abort", onAbort);
        releaseWaiter();
        resolve(res);
      });
    });
  };

  const registerProviders = (catalog: CatalogModel[]) => {
    currentCatalog = catalog;
    for (const spec of specs) {
      pi.registerProvider(spec.id, {
        name: spec.name,
        baseUrl: direct ? spec.directBaseUrl : spec.relayBaseUrl,
        api: spec.api,
        ...(spec.headers ? { headers: spec.headers } : {}),
        ...(spec.streamSimple ? { streamSimple: spec.streamSimple } : {}),
        models: buildModels(catalog, spec.keyType) as unknown as ProviderModelConfig[],
        async refreshModels(context?: { allowNetwork?: boolean; force?: boolean; signal?: AbortSignal }) {
          const latestCache = readCachedCatalog(cachePath);
          if (latestCache && latestCache.models.length > 0) {
            currentCatalog = latestCache.models;
          }
          if (
            !shouldFetchCatalog({
              offline,
              allowNetwork: context?.allowNetwork === true,
              force: context?.force === true,
              cached: latestCache,
              ttlMs: catalogTtlMs,
            })
          ) {
            return buildModels(currentCatalog, spec.keyType) as unknown as ProviderModelConfig[];
          }
          const fresh = await fetchCatalogShared(context?.signal);
          return buildModels(fresh ?? currentCatalog, spec.keyType) as unknown as ProviderModelConfig[];
        },
      });
    }
  };

  // Register immediately from disk cache or static snapshot so pi startup
  // never blocks on a live network round-trip.
  registerProviders(currentCatalog);

  let bgRefreshStarted = false;
  let bgRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  pi.on("session_start", () => {
    if (offline || bgRefreshStarted || shuttingDown) return;
    const latestCache = readCachedCatalog(cachePath);
    if (isCatalogCacheFresh(latestCache, Date.now(), catalogTtlMs)) return;
    bgRefreshStarted = true;
    bgRefreshTimer = setTimeout(() => {
      bgRefreshTimer = null;
      if (shuttingDown) return;
      void fetchCatalogShared(shutdownController.signal).then((fresh) => {
        if (shuttingDown || !fresh || fresh.length === 0) return;
        registerProviders(fresh);
      });
    }, BG_REFRESH_DELAY_MS);
    bgRefreshTimer.unref?.();
  });

  // Cancel any pending background refresh and kill the relay we own when the session ends.
  pi.on("session_shutdown", () => {
    shuttingDown = true;
    if (bgRefreshTimer) {
      clearTimeout(bgRefreshTimer);
      bgRefreshTimer = null;
    }
    shutdownController.abort();
    if (!direct) stopRelay();
  });

  if (!direct) {
    const relayScript = findRelayScript();
    // Hand the relay the same upstream values this process resolved, so a user
    // override applies to both sides from one place (spec §3.3).
    setRelayEnv({
      LETAICODE_UPSTREAM: specs.find((s) => s.transport === "openai-chat")?.directBaseUrl,
      LETAICODE_CLAUDE_UPSTREAM: specs.find((s) => s.transport === "anthropic")?.directBaseUrl,
    });

    // Lazily start the relay before the first request of each session.
    // The event carries only headers, so the provider is read from the
    // context; when it is unavailable, ensure the relay anyway (safe: it is
    // only reachable at 127.0.0.1 and never sees traffic from other providers).
    pi.on("before_provider_headers", async (_event, ctx) => {
      const provider = (ctx.model as { provider?: string } | undefined)?.provider;
      if (typeof provider === "string" && !provider.startsWith("letaicode-")) return;
      await ensureRelay(port, relayScript);
    });

    pi.registerCommand("letaicode-relay", {
      description: "Manage the LetAiCode local relay (status | start | stop)",
      handler: async (args, ctx) => {
        const action = String(args ?? "").trim().split(/\s+/)[0] || "status";
        switch (action) {
          case "status": {
            const probe = await probeRelay(port);
            ctx.ui.notify([
              `Mode: relay (set LETAICODE_DIRECT=1 for direct mode)`,
              `URL: ${relayUrl}`,
              `Status: ${probe === "compatible" ? "healthy" : probe === "stale" ? "stale (older relay without /claude routing)" : "not running"}`,
            ].join("\n"));
            return;
          }
          case "start": {
            await ensureRelay(port, relayScript);
            ctx.ui.notify(`Relay started on ${relayUrl}`);
            return;
          }
          case "stop": {
            stopRelay();
            ctx.ui.notify("Relay stopped.");
            return;
          }
          default:
            ctx.ui.notify("Usage: /letaicode-relay [status|start|stop]");
        }
      },
    });
  }
}

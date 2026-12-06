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
 * Model catalog: fetched from the site's public pricing endpoint at startup
 * and on model refresh, so new models appear without updating the extension.
 * A curated static snapshot is the offline fallback.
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
import { ensureRelay, findRelayScript, probeRelay, setRelayEnv, stopRelay } from "./relay.ts";

const DIRECT = process.env.LETAICODE_DIRECT === "1";
const OFFLINE = process.env.LETAICODE_OFFLINE === "1";
const PORT = Number(process.env.LETAICODE_RELAY_PORT ?? "18081");
const RELAY_URL = `http://127.0.0.1:${PORT}`;

export default async function (pi: ExtensionAPI) {
  let catalog: CatalogModel[] | null = null;
  if (!OFFLINE) catalog = await fetchCatalog();
  const current = (): CatalogModel[] => (catalog && catalog.length > 0 ? catalog : STATIC_CATALOG);

  const specs = buildProviderSpecs(process.env);
  for (const spec of specs) {
    pi.registerProvider(spec.id, {
      name: spec.name,
      baseUrl: DIRECT ? spec.directBaseUrl : spec.relayBaseUrl,
      api: spec.api,
      ...(spec.headers ? { headers: spec.headers } : {}),
      ...(spec.streamSimple ? { streamSimple: spec.streamSimple } : {}),
      models: buildModels(current(), spec.keyType) as unknown as ProviderModelConfig[],
      async refreshModels({ signal }: { signal: AbortSignal }) {
        const fresh = OFFLINE ? null : await fetchCatalog(signal);
        return buildModels(fresh ?? STATIC_CATALOG, spec.keyType) as unknown as ProviderModelConfig[];
      },
    });
  }

  if (!DIRECT) {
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
      await ensureRelay(PORT, relayScript);
    });

    // Kill the relay we own when the session ends.
    pi.on("session_shutdown", () => {
      stopRelay();
    });

    pi.registerCommand("letaicode-relay", {
      description: "Manage the LetAiCode local relay (status | start | stop)",
      handler: async (args, ctx) => {
        const action = String(args ?? "").trim().split(/\s+/)[0] || "status";
        switch (action) {
          case "status": {
            const probe = await probeRelay(PORT);
            ctx.ui.notify([
              `Mode: relay (set LETAICODE_DIRECT=1 for direct mode)`,
              `URL: ${RELAY_URL}`,
              `Status: ${probe === "compatible" ? "healthy" : probe === "stale" ? "stale (older relay without /claude routing)" : "not running"}`,
            ].join("\n"));
            return;
          }
          case "start": {
            await ensureRelay(PORT, relayScript);
            ctx.ui.notify(`Relay started on ${RELAY_URL}`);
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

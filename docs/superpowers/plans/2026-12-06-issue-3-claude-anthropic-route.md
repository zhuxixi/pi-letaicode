# Issue #3 — Claude via native Anthropic route: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every `letaicode-claude` model answer at every Pi thinking level (default included) by switching the CLAUDECODE provider to `anthropic-messages` on the gateway's `/claude` route, with per-model thinking flags and the correct output caps.

**Architecture:** `buildProviderSpecs(env)` is the single pure function that decides, per key type, which `api` / base URLs / headers / `streamSimple` a provider registers with; `index.ts` only wires its output into `pi.registerProvider`. `relay/relay.py` gains a pure `route(path)` that strips the `/claude` prefix and forwards to one of two upstream bases. The catalog learns two per-model facts (`adaptiveThinking`, `maxTokens: 64000` on the two legacy models) and emits `compat.forceAdaptiveThinking` accordingly.

**Tech Stack:** TypeScript (run by Pi's extension loader, Node ≥ 22.6), `node:test` + `node:assert/strict` with `--experimental-strip-types`, Python 3 `http.server` + `unittest` for the relay, `@earendil-works/pi-ai` 1.8.0 / `@earendil-works/pi-coding-agent` 1.8.0 as pinned devDependencies.

**Spec:** `docs/superpowers/specs/2026-12-06-issue-3-claude-anthropic-route-design.md` (acceptance IDs A1–A14 are referenced throughout; the spec's §7 testability split is binding).

## Global Constraints

- Worktree root for every path in this plan: `/home/elling/work/git-repo/pi-letaicode/.pi/worktrees/issue-3-claude-anthropic-route` (branch `issue-3-claude-anthropic-route`). Never edit the main checkout.
- `npm install` has already been run inside the worktree (`node_modules/` is gitignored). Baseline before any change: `npm run typecheck` → 0 errors, `npm test` → 31 pass.
- Anthropic base URL must **not** end in `/v1` (Pi's Anthropic client appends `/v1/messages`; the gateway 404s on `/claude/v1/v1/messages`). Default `https://callyouai.com/claude`.
- Relay `route()` must **strip** the `/claude` prefix: `/claude/v1/messages` → `LETAICODE_CLAUDE_UPSTREAM + "/v1/messages"`. Never produce `…/claude/claude/…`.
- `gpt-image-2.5-sunburst` (CLAUDECODE key) stays emitted unchanged; it is declared non-functional pending #6 and is not a failure of this change.
- No new npm dependencies. No change to the Codex / Gemini / 国产 providers' transport (`openai-completions` on `/codex`).
- `git add` by explicit file path only; never `git add -A`. Conventional-commit messages. Commit messages and code comments in English.

## Review Focus

Conditions the spec implies but no happy-path test exercises; each has a pinning test in the owning task.

1. A user sets `LETAICODE_CLAUDE_UPSTREAM` with a trailing slash — the relay must not produce `https://host/claude//v1/messages`. (Task 3)
2. A request path is exactly `/claude` or `/claude/` — `route()` must not raise; the gateway then answers a normal 404, never a Python traceback. (Task 3)
3. The live catalog returns a CLAUDECODE model that is not in `CURATED` (a new Claude model appears) — `buildModels` must emit `compat.forceAdaptiveThinking: true`, because new Claude models are adaptive-generation. (Task 2)
4. `LETAICODE_RELAY_PORT` is non-numeric — `buildProviderSpecs` must not throw at registration; it yields `NaN` in the relay URL exactly as the previous `Number(...)` constant did, and the relay layer reports it. (Task 1)
5. Direct mode (`LETAICODE_DIRECT=1`) — the browser `User-Agent` header must be present on **all four** specs, including the Anthropic one. (Task 1)

---

### Task 1: `buildProviderSpecs` — per-key-type transport, base URLs, headers and `streamSimple`

**Files:**
- Modify: `src/catalog.ts` (add imports at top; append new section at end of file)
- Create: `src/provider-specs.test.ts`
- Not yet in the `npm test` list — Task 5 adds it

**Interfaces:**
- Consumes: `KeyType` (existing type in `catalog.ts`), `wrapStreamSimple` from `./provider.ts` (existing), `ProviderStreams` type and `openAICompletionsApi` from `@earendil-works/pi-ai/compat`.
- Produces:
  ```ts
  export type Transport = "openai-chat" | "anthropic";
  export interface ProviderSpec {
    id: string; name: string; keyType: KeyType; transport: Transport;
    api: "openai-completions" | "anthropic-messages";
    relayBaseUrl: string; directBaseUrl: string;
    headers?: Record<string, string>;
    streamSimple?: ProviderStreams["streamSimple"];
  }
  export function buildProviderSpecs(env: Record<string, string | undefined>): ProviderSpec[];
  ```
  Task 4 consumes `ProviderSpec` and `buildProviderSpecs` to replace the `PROVIDERS` constant and the registration loop in `index.ts`.

- [ ] **Step 1: Write the failing test**

Create `src/provider-specs.test.ts`:

```ts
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-strip-types --test src/provider-specs.test.ts`
Expected: FAIL — `buildProviderSpecs` / `BROWSER_UA` are not exported by `./catalog.ts`.

- [ ] **Step 3: Write minimal implementation**

At the very top of `src/catalog.ts`, before the existing docblock, add:

```ts
import type { ProviderStreams } from "@earendil-works/pi-ai/compat";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import { wrapStreamSimple } from "./provider.ts";
```

Append at the end of `src/catalog.ts`:

```ts
// ---------------------------------------------------------------------------
// Provider specs: per key type, which transport / base URLs / headers / streamSimple
// ---------------------------------------------------------------------------

export type Transport = "openai-chat" | "anthropic";

export interface ProviderSpec {
  id: string;
  name: string;
  keyType: KeyType;
  transport: Transport;
  api: "openai-completions" | "anthropic-messages";
  /** Relay-mode base URL handed to pi.registerProvider. */
  relayBaseUrl: string;
  /** Direct-mode base URL (LETAICODE_DIRECT=1). */
  directBaseUrl: string;
  /** Direct mode only: browser-like User-Agent (the gateway's WAF scores the header). */
  headers?: Record<string, string>;
  /** Present only when the registration should attach a stream wrapper. */
  streamSimple?: ProviderStreams["streamSimple"];
}

const PROVIDER_IDS: Array<{ id: string; name: string; keyType: KeyType; transport: Transport }> = [
  { id: "letaicode-claude", name: "LetAiCode Claude", keyType: "CLAUDECODE", transport: "anthropic" },
  { id: "letaicode-codex", name: "LetAiCode Codex", keyType: "CODEX", transport: "openai-chat" },
  { id: "letaicode-gemini", name: "LetAiCode Gemini", keyType: "GEMINI", transport: "openai-chat" },
  { id: "letaicode-guomo", name: "LetAiCode 国产", keyType: "GUOMO", transport: "openai-chat" },
];

const DEFAULT_OPENAI_UPSTREAM = "https://callyouai.com/codex";
const DEFAULT_CLAUDE_UPSTREAM = "https://callyouai.com/claude";

/** Browser-like User-Agent sent in direct mode (the gateway's WAF scores the UA header). */
export const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

function trimSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * Resolve the four provider specs from the environment. Pure: reads only its
 * argument. `LETAICODE_RELAY_PORT` is coerced with Number() exactly like the
 * previous `index.ts` constant did; a non-numeric value yields NaN and is
 * reported by the relay layer, not here.
 */
export function buildProviderSpecs(env: Record<string, string | undefined>): ProviderSpec[] {
  const port = Number(env.LETAICODE_RELAY_PORT ?? "18081");
  const relayBase = `http://127.0.0.1:${port}`;
  const openaiUpstream = trimSlashes(env.LETAICODE_UPSTREAM ?? DEFAULT_OPENAI_UPSTREAM);
  const claudeUpstream = trimSlashes(env.LETAICODE_CLAUDE_UPSTREAM ?? DEFAULT_CLAUDE_UPSTREAM);
  const headers = env.LETAICODE_DIRECT === "1" ? { "User-Agent": BROWSER_UA } : undefined;
  const inner = openAICompletionsApi().streamSimple;
  return PROVIDER_IDS.map((p): ProviderSpec => {
    if (p.transport === "anthropic") {
      return {
        id: p.id, name: p.name, keyType: p.keyType, transport: p.transport,
        api: "anthropic-messages",
        relayBaseUrl: `${relayBase}/claude`,
        directBaseUrl: claudeUpstream,
        ...(headers ? { headers } : {}),
      };
    }
    return {
      id: p.id, name: p.name, keyType: p.keyType, transport: p.transport,
      api: "openai-completions",
      relayBaseUrl: relayBase,
      directBaseUrl: openaiUpstream,
      ...(headers ? { headers } : {}),
      streamSimple: wrapStreamSimple(inner),
    };
  });
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --experimental-strip-types --test src/provider-specs.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Run typecheck and the existing suite**

Run: `npm run typecheck && npm test`
Expected: 0 errors; 31 pass (the new file is not in the `npm test` list until Task 5).

- [ ] **Step 6: Commit**

```bash
git add src/catalog.ts src/provider-specs.test.ts
git commit -m "feat: add buildProviderSpecs — per-key-type transport, base URLs, headers and streamSimple"
```

---

### Task 2: Catalog — `adaptiveThinking`, legacy `maxTokens: 64000`, full `TLM_CLAUDE`, `compat` emission

**Files:**
- Modify: `src/catalog.ts` — `CuratedMeta` (lines 22–31 after Task 1's import shift), `TLM_CLAUDE`, the 14 Claude `CURATED` entries, `buildModels`
- Create: `src/catalog.test.ts`

**Interfaces:**
- Consumes: `CuratedMeta`, `CURATED`, `STATIC_CATALOG`, `buildModels` (existing).
- Produces: `CuratedMeta.adaptiveThinking?: boolean`; `buildModels()` output for CLAUDECODE chat models carries `compat: { forceAdaptiveThinking: boolean }`; Claude `thinkingLevelMap` becomes `{ off:"off", minimal:null, low:"low", medium:"medium", high:"high", xhigh:"xhigh", max:"max" }`. Task 4 and the manual matrix consume these.

- [ ] **Step 1: Write the failing test**

Create `src/catalog.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildModels, STATIC_CATALOG } from "./catalog.ts";

type Model = Record<string, unknown>;
const claudeModels = (): Model[] => buildModels(STATIC_CATALOG, "CLAUDECODE") as unknown as Model[];
const byId = (id: string) => claudeModels().find((m) => m.id === id)!;

const ADAPTIVE = [
  "claude-opus-5", "claude-opus-5-5", "claude-sonnet-5-5", "claude-sonnet-5",
  "claude-fable-5", "claude-fable-5-1", "claude-fable-5-2",
  "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6",
  "claude-sonnet-4-6", "claude-sonnet-4-5",
];
const LEGACY = ["claude-opus-4-5", "claude-haiku-4-5"];

test("A1: adaptive Claude models carry compat.forceAdaptiveThinking === true", () => {
  for (const id of ADAPTIVE) assert.deepEqual(byId(id).compat, { forceAdaptiveThinking: true }, id);
});

test("A1: legacy Claude models carry compat.forceAdaptiveThinking === false", () => {
  for (const id of LEGACY) assert.deepEqual(byId(id).compat, { forceAdaptiveThinking: false }, id);
});

test("A1: gpt-image-2.5-sunburst is still emitted under CLAUDECODE and carries no compat", () => {
  const m = byId("gpt-image-2.5-sunburst");
  assert.ok(m);
  assert.equal("compat" in m, false);
});

test("A1: non-CLAUDECODE models carry no compat field", () => {
  for (const keyType of ["CODEX", "GEMINI", "GUOMO"] as const) {
    for (const m of buildModels(STATIC_CATALOG, keyType) as unknown as Model[]) {
      assert.equal("compat" in m, false, `${keyType}/${String(m.id)}`);
    }
  }
});

test("A2: legacy models get maxTokens 64000; every other Claude model keeps 128000", () => {
  for (const id of LEGACY) assert.equal(byId(id).maxTokens, 64000, id);
  for (const id of ADAPTIVE) assert.equal(byId(id).maxTokens, 128000, id);
});

test("A3: Claude thinkingLevelMap is identity for six levels and hides minimal", () => {
  const tlm = byId("claude-opus-5-5").thinkingLevelMap as Record<string, string | null>;
  assert.deepEqual(tlm, { off: "off", minimal: null, low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" });
  assert.deepEqual(byId("claude-opus-4-5").thinkingLevelMap, tlm);
});

test("Review-Focus 3: an unknown CLAUDECODE model from the live catalog defaults to adaptive", () => {
  const live = [
    ...STATIC_CATALOG,
    { modelId: "claude-opus-9", keyType: "CLAUDECODE" as const, inputPrice: 1, outputPrice: 1, supportsImages: true },
  ];
  const m = (buildModels(live, "CLAUDECODE") as unknown as Model[]).find((x) => x.id === "claude-opus-9")!;
  assert.deepEqual(m.compat, { forceAdaptiveThinking: true });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --experimental-strip-types --test src/catalog.test.ts`
Expected: FAIL — `compat` is `undefined` on Claude models and `maxTokens` is 128000 on the legacy models.

- [ ] **Step 3: Write minimal implementation**

(a) Extend `CuratedMeta` with one field:

```ts
  /** anthropic-messages only: send thinking.type=adaptive + output_config.effort. */
  adaptiveThinking?: boolean;
```

(b) Replace `TLM_CLAUDE`:

```ts
/** Identity map so the wire effort equals the Pi level; minimal is hidden (gateway never accepts it). */
const TLM_CLAUDE: Record<string, string | null> = {
  off: "off",
  minimal: null,
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};
```

(c) On the 12 adaptive Claude entries (every `claude-*` entry in `CURATED` except `claude-opus-4-5` and `claude-haiku-4-5`), insert `adaptiveThinking: true,` right after `thinkingLevelMap: TLM_CLAUDE,`. Example:

```ts
  "claude-opus-5": { name: "Claude Opus 5", reasoning: true, thinkingLevelMap: TLM_CLAUDE, adaptiveThinking: true, input: CHAT_INPUT },
```

On the two legacy entries, add both flags:

```ts
  "claude-opus-4-5": { name: "Claude Opus 4.5", reasoning: true, thinkingLevelMap: TLM_CLAUDE, adaptiveThinking: false, maxTokens: 64000, input: CHAT_INPUT },
  "claude-haiku-4-5": { name: "Claude Haiku 4.5", reasoning: true, thinkingLevelMap: TLM_CLAUDE, adaptiveThinking: false, maxTokens: 64000, input: CHAT_INPUT },
```

(d) In `buildModels`, inside the `CURATED[entry.modelId] ?? { … }` fallback object, add after `isImageModel: entry.modelId.startsWith("gpt-image"),`:

```ts
      adaptiveThinking: keyType === "CLAUDECODE" && !entry.modelId.startsWith("gpt-image"),
```

and directly after the line `if (!isImage && curated.thinkingLevelMap) model.thinkingLevelMap = curated.thinkingLevelMap;` add:

```ts
    if (!isImage && keyType === "CLAUDECODE" && typeof curated.adaptiveThinking === "boolean") {
      model.compat = { forceAdaptiveThinking: curated.adaptiveThinking };
    }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --experimental-strip-types --test src/catalog.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 5: Run typecheck and the existing suite**

Run: `npm run typecheck && npm test`
Expected: 0 errors; 31 pass.

- [ ] **Step 6: Commit**

```bash
git add src/catalog.ts src/catalog.test.ts
git commit -m "feat: per-model adaptive-thinking flag, 64k cap on legacy Claude models, compat emission"
```

---

### Task 3: Relay — pure `route(path)` with `/claude` prefix strip and two upstreams

**Files:**
- Modify: `relay/relay.py` (docblock lines 6–9, `UPSTREAM` constant line 29, `_forward` line 72)
- Create: `relay/test_relay.py`

**Interfaces:**
- Consumes: env vars `LETAICODE_UPSTREAM`, `LETAICODE_CLAUDE_UPSTREAM` (read at call time).
- Produces: `route(path: str) -> str` — module-level, pure, no socket. `_forward()` calls it. Task 4 passes the extension's resolved values into the relay child env.

- [ ] **Step 1: Write the failing test**

Create `relay/test_relay.py`. The relay directory is not a package, so the module is loaded from its file path:

```python
#!/usr/bin/env python3
"""Unit tests for relay.route() — no socket, no curl."""
import importlib.util
import os
import pathlib
import unittest
from unittest import mock

_HERE = pathlib.Path(__file__).resolve().parent
_SPEC = importlib.util.spec_from_file_location("letaicode_relay", _HERE / "relay.py")
relay = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(relay)


class RouteTests(unittest.TestCase):
    def env(self, **overrides):
        base = {
            "LETAICODE_UPSTREAM": "https://gw.example.com/codex",
            "LETAICODE_CLAUDE_UPSTREAM": "https://gw.example.com/claude",
        }
        base.update(overrides)
        return mock.patch.dict(os.environ, base, clear=False)

    def test_a6_claude_prefix_is_stripped(self):
        with self.env():
            self.assertEqual(relay.route("/claude/v1/messages"), "https://gw.example.com/claude/v1/messages")

    def test_a6_other_paths_go_to_openai_upstream_unchanged(self):
        with self.env():
            self.assertEqual(relay.route("/chat/completions"), "https://gw.example.com/codex/chat/completions")
            self.assertEqual(relay.route("/models"), "https://gw.example.com/codex/models")

    def test_a6_never_doubles_the_claude_prefix(self):
        with self.env():
            self.assertNotIn("/claude/claude/", relay.route("/claude/v1/messages"))

    def test_a6_env_overrides_change_the_upstream(self):
        with self.env(LETAICODE_CLAUDE_UPSTREAM="https://other.example.com/anthropic"):
            self.assertEqual(relay.route("/claude/v1/messages"), "https://other.example.com/anthropic/v1/messages")

    def test_review_focus_1_trailing_slash_in_env_is_trimmed(self):
        with self.env(LETAICODE_CLAUDE_UPSTREAM="https://gw.example.com/claude/"):
            self.assertEqual(relay.route("/claude/v1/messages"), "https://gw.example.com/claude/v1/messages")

    def test_review_focus_2_bare_prefix_does_not_raise(self):
        with self.env():
            self.assertEqual(relay.route("/claude"), "https://gw.example.com/claude")
            self.assertEqual(relay.route("/claude/"), "https://gw.example.com/claude/")

    def test_a6_defaults_match_the_gateway(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("LETAICODE_")}
        with mock.patch.dict(os.environ, env, clear=True):
            self.assertEqual(relay.route("/claude/v1/messages"), "https://callyouai.com/claude/v1/messages")
            self.assertEqual(relay.route("/chat/completions"), "https://callyouai.com/codex/chat/completions")


if __name__ == "__main__":
    unittest.main()
```

- [ ] **Step 2: Run test to verify it fails**

Run (from the worktree root): `python3 -m unittest relay/test_relay.py`
Expected: FAIL — `AttributeError: module 'letaicode_relay' has no attribute 'route'`.

- [ ] **Step 3: Write minimal implementation**

In `relay/relay.py`, replace the docblock sentence that begins `Forwards requests to https://callyouai.com/codex via \`curl\` subprocess` and ends with `passthrough.` with:

```python
Forwards requests to the LetAiCode gateway via `curl` subprocess, because
the site's Cloudflare WAF blocks Python TLS fingerprints on the API
routes but allows curl's. Two upstream routes:
  /claude/<rest>  -> LETAICODE_CLAUDE_UPSTREAM + <rest>   (Anthropic Messages)
  anything else   -> LETAICODE_UPSTREAM + path            (OpenAI Chat Completions)
```

Replace the single line `UPSTREAM = os.environ.get("LETAICODE_UPSTREAM", "https://callyouai.com/codex").rstrip("/")` with:

```python
DEFAULT_OPENAI_UPSTREAM = "https://callyouai.com/codex"
DEFAULT_CLAUDE_UPSTREAM = "https://callyouai.com/claude"


def _env_url(name: str, default: str) -> str:
    return os.environ.get(name, default).rstrip("/")


def route(path: str) -> str:
    """Map an incoming request path to its upstream URL. Pure; reads os.environ at call time.

    The ``/claude`` prefix is stripped because the Claude upstream base already
    carries that segment; forwarding it would yield ``/claude/claude/v1/messages``,
    which the gateway answers with 404.
    """
    if path.startswith("/claude/"):
        return _env_url("LETAICODE_CLAUDE_UPSTREAM", DEFAULT_CLAUDE_UPSTREAM) + path[len("/claude"):]
    if path == "/claude":
        return _env_url("LETAICODE_CLAUDE_UPSTREAM", DEFAULT_CLAUDE_UPSTREAM)
    return _env_url("LETAICODE_UPSTREAM", DEFAULT_OPENAI_UPSTREAM) + path
```

In `_forward()`, replace the argument `UPSTREAM + self.path,` with:

```python
            route(self.path),
```

- [ ] **Step 4: Run test to verify it passes**

Run: `python3 -m unittest relay/test_relay.py`
Expected: `Ran 7 tests … OK`.

- [ ] **Step 5: Smoke-test the running relay against a fake upstream**

```bash
cd /home/elling/work/git-repo/pi-letaicode/.pi/worktrees/issue-3-claude-anthropic-route
# Fake upstream that echoes the path it received, so we can see what curl actually hit.
python3 - <<'PY' &
import http.server, json
class H(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get("content-length", 0)); self.rfile.read(n)
        body = json.dumps({"hit": self.path}).encode()
        self.send_response(200); self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def log_message(self, *a): pass
http.server.HTTPServer(("127.0.0.1", 18099), H).serve_forever()
PY
FAKE_PID=$!
LETAICODE_UPSTREAM=http://127.0.0.1:18099/codex LETAICODE_CLAUDE_UPSTREAM=http://127.0.0.1:18099/claude \
  python3 relay/relay.py 18082 &
RELAY_PID=$!
sleep 1
curl -s http://127.0.0.1:18082/claude/v1/messages -X POST -d '{}'   # expect {"hit": "/claude/v1/messages"}
curl -s http://127.0.0.1:18082/chat/completions -X POST -d '{}'    # expect {"hit": "/codex/chat/completions"}
curl -s http://127.0.0.1:18082/healthz                              # expect {"ok": true}
kill $RELAY_PID $FAKE_PID
```

Expected: the three bodies shown in the comments. If the first echoes `/claude/claude/…`, the strip is not wired into `_forward()`.

- [ ] **Step 6: Commit**

```bash
git add relay/relay.py relay/test_relay.py
git commit -m "feat: relay routes /claude to a second upstream and strips the prefix"
```

---

### Task 4: `index.ts` wiring and relay env propagation

**Files:**
- Modify: `src/index.ts` (whole file rewritten)
- Modify: `src/relay.ts` (`ensureRelay` spawn env; new `setRelayEnv`)
- Test: `src/provider-specs.test.ts` (Task 1) already covers the decisions; this task adds no new unit test because `index.ts` is pure wiring (spec §7)

**Interfaces:**
- Consumes: `ProviderSpec`, `buildProviderSpecs` from `./catalog.ts`.
- Produces: `setRelayEnv(env: Record<string, string | undefined>): void` in `relay.ts`; the registration side effect; `/letaicode-relay status` output unchanged.

- [ ] **Step 1: Rewrite `src/index.ts`**

Replace the entire file with:

```ts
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
import { ensureRelay, findRelayScript, isRelayHealthy, setRelayEnv, stopRelay } from "./relay.ts";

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
            const healthy = await isRelayHealthy(PORT);
            ctx.ui.notify([
              `Mode: relay (set LETAICODE_DIRECT=1 for direct mode)`,
              `URL: ${RELAY_URL}`,
              `Status: ${healthy ? "healthy" : "not running"}`,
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
```

- [ ] **Step 2: Add `setRelayEnv` to `src/relay.ts`**

Directly below the existing `let owned = false;` line add:

```ts
let relayEnv: Record<string, string | undefined> = {};

/** Extra environment for the relay child (resolved upstream URLs). Call before ensureRelay(). */
export function setRelayEnv(env: Record<string, string | undefined>): void {
  relayEnv = { ...env };
}
```

In `ensureRelay`, replace `const py = spawn("python3", [script, String(port)], { stdio: "ignore" });` with:

```ts
  const py = spawn("python3", [script, String(port)], {
    stdio: "ignore",
    env: { ...process.env, ...relayEnv },
  });
```

Note: `{ ...process.env, ...relayEnv }` spreads an explicit `undefined` value as the key `LETAICODE_UPSTREAM=undefined`? No — Node's `spawn` serialises `env` entries whose value is `undefined` by skipping them (it filters non-string values), so an unset override falls back to the relay's own defaults. Verify this in Step 4's smoke run.

- [ ] **Step 3: Run typecheck and the suite**

Run: `npm run typecheck && npm test`
Expected: 0 errors; 31 pass.

- [ ] **Step 4: Load smoke — start Pi in print mode with the worktree extension and check registration**

```bash
cd /home/elling/work/git-repo/pi-letaicode/.pi/worktrees/issue-3-claude-anthropic-route
LETAICODE_OFFLINE=1 pi -e "$PWD" --list-models 2>&1 | rg -i 'letaicode-claude/claude-opus-5-5|letaicode-codex/gpt-6.2-sol' | head
```

Expected: both model ids listed, no "no api provider registered" error. (`-e` is used here only for a one-shot listing with `--no-session`-style semantics; it is **not** used for the manual matrix, see Task 6.)

- [ ] **Step 5: Commit**

```bash
git add src/index.ts src/relay.ts
git commit -m "refactor: register letaicode providers from buildProviderSpecs; Claude on anthropic-messages"
```

---

### Task 5: `package.json` test list and README

**Files:**
- Modify: `package.json` (`test` script)
- Modify: `README.md` (provider note, "How it works" first bullet, env-var table, image-model note)

**Interfaces:**
- Consumes: nothing new.
- Produces: `npm test` executes `catalog.test.ts` and `provider-specs.test.ts`; README documents the `/claude` route.

- [ ] **Step 1: Verify the pinning check fails first**

Run: `npm test 2>&1 | rg -o 'src/catalog\.test\.ts|src/provider-specs\.test\.ts' | sort -u`
Expected: empty output (neither file is in the script yet).

- [ ] **Step 2: Edit `package.json`**

Replace the `test` script with:

```json
"test": "node --experimental-strip-types --test src/normalize.test.ts src/provider.test.ts src/provider.integration.test.ts src/catalog.test.ts src/provider-specs.test.ts",
```

- [ ] **Step 3: Edit `README.md`**

- After the "What you get" provider table, add: `The Claude provider talks to the gateway with the Anthropic Messages format on \`/claude\`; the other three use OpenAI Chat Completions on \`/codex\`.`
- In "How it works", replace the **One API format for everything.** bullet with:

> **Two routes, one extension.** Codex, Gemini and 国产 models speak OpenAI Chat Completions on `https://callyouai.com/codex`; Claude models speak Anthropic Messages on `https://callyouai.com/claude`, because the gateway requires Anthropic-native adaptive thinking for them. The bundled relay routes `/claude/*` to the second upstream.

- In the environment-variable table, add one row:

```
| `LETAICODE_CLAUDE_UPSTREAM` | `https://callyouai.com/claude` | Claude (Anthropic Messages) upstream base. Do not end it with `/v1`; Pi appends `/v1/messages`. |
```

- Where image models are described, add: `\`letaicode-claude/gpt-image-2.5-sunburst\` is listed by the gateway but is not callable through either chat transport today; proper image-model support is tracked in #6.`

- [ ] **Step 4: Run the pinning check and the full suite**

Run: `npm test 2>&1 | rg -o 'src/catalog\.test\.ts|src/provider-specs\.test\.ts' | sort -u`
Expected: exactly two lines, `src/catalog.test.ts` and `src/provider-specs.test.ts`.

Run: `npm test 2>&1 | tail -8`
Expected: `# pass 45`, `# fail 0` (31 existing + 7 catalog + 7 provider-specs).

Run: `npm run typecheck && python3 -m unittest relay/test_relay.py`
Expected: 0 errors; `Ran 7 tests … OK`.

- [ ] **Step 5: Commit**

```bash
git add package.json README.md
git commit -m "docs: document the /claude route and LETAICODE_CLAUDE_UPSTREAM; run the new test files"
```

---

### Task 6: Manual acceptance A8–A13 (spec §6) — requires a decision from the user before starting

**Files:**
- Read: everything. No commits.

**Interfaces:**
- Consumes: the finished branch.
- Produces: recorded results for the PR body (each of A8–A13 either passing with the observed output, or `pending` / `not applicable` with the reason).

The shared preconditions in spec §6 apply. Precondition 1 needs the code to be on Pi's **loaded** path, and `~/.pi/agent/extensions/pi-letaicode` is a symlink to the main checkout. Before the PR can be opened under the `design-only` gate, there are only two honest options, and the choice belongs to the user because it touches `~/.pi/agent`:

- **Option A — temporary symlink repoint.** `ln -sfn /home/elling/work/git-repo/pi-letaicode/.pi/worktrees/issue-3-claude-anthropic-route ~/.pi/agent/extensions/pi-letaicode`, run A8–A13, then `ln -sfn /home/elling/work/git-repo/pi-letaicode ~/.pi/agent/extensions/pi-letaicode` to restore. Do not combine with `pi -e` (double registration).
- **Option B — record A8–A13 as `pending` in the PR body** and run them after merge on the main checkout (`git pull`, then the same commands). The spec's precondition 1 explicitly allows "合入后 git pull 主 checkout".

- [ ] **Step 1: Ask the user which option; do not touch the symlink without an explicit answer.**

- [ ] **Step 2: Preconditions**

```bash
pkill -f relay/relay.py || true            # no stale relay without /claude routing
```

- [ ] **Step 3: A8 — relay mode, every level**

```bash
for lvl in "" :off :low :medium :high :xhigh :max; do
  printf '%-8s ' "${lvl:-default}"
  pi -p --no-session --no-tools --model "letaicode-claude/claude-opus-5-5${lvl}" "reply with exactly: ok" 2>&1 | tail -1
done
```
Expected: seven lines, each `ok`, no `400`.

- [ ] **Step 4: A9 — direct mode**

Same loop with `LETAICODE_DIRECT=1` exported. If any run prints `error code: 1010` / HTTP 403, record A9 as **not applicable** with the error text (spec §6 precondition 4).

- [ ] **Step 5: A10 — legacy models**

```bash
for m in claude-opus-4-5 claude-haiku-4-5; do
  pi -p --no-session --no-tools --model "letaicode-claude/${m}:medium" "reply with exactly: ok" 2>&1 | tail -1
  LETAICODE_DIRECT=1 pi -p --no-session --no-tools --model "letaicode-claude/${m}:medium" "reply with exactly: ok" 2>&1 | tail -1
done
```
Expected: four lines, each `ok`, no `max_tokens` 400 (direct runs subject to the same 1010 exemption).

- [ ] **Step 6: A11 — no regression on the other providers (relay mode)**

```bash
pi -p --no-session --no-tools --model letaicode-codex/gpt-6.2-sol:medium "reply with exactly: ok" 2>&1 | tail -1
pi -p --no-session --no-tools --model letaicode-gemini/gemini-4-argon:medium "reply with exactly: ok" 2>&1 | tail -1
pi -p --no-session --no-tools --model letaicode-guomo/deepseek-v4-pro-0813:high "reply with exactly: ok" 2>&1 | tail -1
```
Expected: three normal replies.

- [ ] **Step 7: A12 — prompt cache on the Claude route**

Start an interactive session on `letaicode-claude/claude-opus-5-5`, send two messages, run `/cost`; or read the session jsonl's second assistant `usage`. Expected: `cacheRead > 0` on the second message.

- [ ] **Step 8: A13 — multi-turn tool use**

Interactive session on `letaicode-claude/claude-sonnet-5-5:medium`, a task needing ≥ 2 tool calls (e.g. "list the files in src/ and then show the first line of each"). Expected: completes; no 400 on thinking-block replay.

- [ ] **Step 9: Record results**

Write the observed outputs into the PR body under "Manual acceptance (A8–A13)"; anything not run is `pending` with the reason, never implied passing.

---

## Self-review

- **Spec coverage:** A1–A3 → Task 2; A4–A5 → Task 1; A6 → Task 3; A7 → every task's typecheck step; A8–A13 → Task 6; A14 → Task 5 Step 4. No acceptance ID is left without a task; no task lacks an acceptance ID.
- **Placeholder scan:** no TBD/TODO; every code step shows its content; no "similar to Task N".
- **Type consistency:** `ProviderSpec` fields (`id, name, keyType, transport, api, relayBaseUrl, directBaseUrl, headers?, streamSimple?`) are identical in Task 1's interface, Task 1's tests and Task 4's spread; `setRelayEnv` is defined in Task 4 Step 2 and called in Task 4 Step 1 with the same signature; `route(path) -> str` is defined and tested in Task 3 and called nowhere else in TypeScript.
- **Review Focus:** RF1 and RF2 → Task 3 tests; RF3 → Task 2 test; RF4 and RF5 → Task 1 tests.

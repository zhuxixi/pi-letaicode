# Spec — issue #3: route `letaicode-claude` through the gateway's native Anthropic endpoint

Drafted: zai-coding-cn/glm-5.4 (selected) · zai-coding-cn/glm-5.4 (physical) @ 2026-12-06T16:40:00+08:00
Revised: zai-coding-cn/glm-5.4 (selected) · zai-coding-cn/glm-5.4 (physical) @ 2026-12-06T17:05:00+08:00（round 1：R1-G1/G2/G3、R1-D1–D6）
Revised: zai-coding-cn/glm-5.4 (selected) · zai-coding-cn/glm-5.4 (physical) @ 2026-12-06T17:40:00+08:00（round 2：R2-D1/D2/D3 细化）

## 1. Problem

Every model under `letaicode-claude` answers HTTP 400 unless the thinking level is one of
`off`, `xhigh`, `max`. Pi's default level (`medium`) therefore fails on the first message.

Root cause (confirmed at the protocol level, see `research/protocol-probe.md`): the extension
registers every provider as `api: "openai-completions"` against `/codex`. For Claude models the
gateway requires Anthropic-native adaptive thinking (`thinking.type=adaptive` +
`output_config.effort`); Pi's chat-completions transport serialises thinking as
`reasoning_effort`, which the gateway rejects. `:off` works only because it sends no reasoning
field at all.

The same key works through `POST /claude/v1/messages` with adaptive thinking (200) and returns
`cache_creation_input_tokens` / `cache_read_input_tokens`, so prompt caching is live on that route.

## 2. Goal and non-goals

**Goal.** `letaicode-claude` models respond at every thinking level Pi offers, with the default
level working out of the box, via the gateway's Anthropic-native route.

**In scope.**
- Provider registration for the CLAUDECODE key type switches to `api: "anthropic-messages"` and a
  `/claude` base URL, in both relay and direct mode.
- Relay learns to route by path prefix so one process can serve `/claude` and `/codex`.
- Per-model Anthropic compatibility flags and the correct output cap for the two legacy models.
- `closes #4` as a side effect: the two 64000-cap models get an explicit `maxTokens`.

**Non-goals.**
- Removing the relay (tracked in #8, sequenced after this).
- Changing the Codex / Gemini / 国产 providers; they stay on `openai-completions` + `/codex`.
- Catalog coverage or image-model detection (#6).
- README `pi login` fix (#5), except the one paragraph this change makes stale.

## 3. Design

### 3.1 Provider registration becomes per key type

Type `ProviderSpec` carries the resolved transport, `api`, both base URLs and the `streamSimple`
field the registration object will expose:

```ts
type Transport = "openai-chat" | "anthropic";
interface ProviderSpec {
  id: string;
  name: string;
  keyType: KeyType;
  transport: Transport;
  api: "openai-completions" | "anthropic-messages";
  /** Relay-mode base URL handed to pi.registerProvider. */
  relayBaseUrl: string;
  /** Direct-mode base URL (LETAICODE_DIRECT=1). */
  directBaseUrl: string;
  /** Present only for transport "openai-chat"; undefined for "anthropic". */
  streamSimple?: ProviderStreams["streamSimple"];
}
```

- `CLAUDECODE` → `anthropic`; the other three → `openai-chat`.
- `api`, `baseUrl` and `streamSimple` are derived from `transport` by `buildProviderSpecs(env)` (§7):

| transport | `api` | relay `baseUrl` | direct `baseUrl` | `streamSimple` |
|---|---|---|---|---|
| `openai-chat` | `openai-completions` | `http://127.0.0.1:PORT` | `LETAICODE_UPSTREAM` (default `https://callyouai.com/codex`) | `wrapStreamSimple(openAICompletionsApi().streamSimple)` |
| `anthropic` | `anthropic-messages` | `http://127.0.0.1:PORT/claude` | `LETAICODE_CLAUDE_UPSTREAM` (default `https://callyouai.com/claude`) | not present |

`index.ts` is pure wiring: it spreads each spec into `pi.registerProvider(spec.id, { name, api, baseUrl: DIRECT ?
spec.directBaseUrl : spec.relayBaseUrl, headers?, ...(spec.streamSimple ? { streamSimple: spec.streamSimple } : {}),
models, refreshModels })`. A5 asserts on the object `buildProviderSpecs` returns, which is the same
object the registration reads from.

URL arithmetic, verified against the gateway: Pi's OpenAI client posts to `baseUrl +
"/chat/completions"` and Pi's Anthropic client posts to `baseUrl + "/v1/messages"`. The gateway
serves `/codex/chat/completions` and `/claude/v1/messages`; it returns 404 for `/claude/v1/v1/messages`
and 405 for `/v1/messages`. So the Anthropic base **must not** include `/v1`.

**Why two upstream env vars instead of deriving `/claude` from `LETAICODE_UPSTREAM`:** the
existing variable's default already ends in `/codex`; stripping that suffix is a string hack that
breaks the moment someone points it at a proxy with a different layout. A separate variable is
explicit and costs one line of documentation.

### 3.2 `streamSimple` is not wrapped for the Anthropic transport

`wrapStreamSimple` strips a literal `<thinking>…</thinking>` block from the first text delta of a
chat-completions stream. That leak was observed on `letaicode-codex` (#2) and has never been
observed on `letaicode-claude`; the Anthropic route returns thinking as a structured
`{type:"thinking"}` block, not as text, so there is nothing for the filter to strip. Keeping the
wrapper off the Anthropic path avoids re-wrapping a different event shape for no benefit.

The composer only routes through `extension.streamSimple` when `model.api === extension.api`
(`provider-composer.js:379`). With one `api` per provider that condition is exact for every
provider, so registering the wrapper only on `openai-chat` providers is sufficient and needs no
per-model `api`.

### 3.3 Relay routes by path prefix

`relay/relay.py` replaces `UPSTREAM + self.path` with a prefix table. The incoming `/claude`
prefix is **stripped** by the router, because both upstream bases already carry their own route
segment (`https://callyouai.com/claude` and `https://callyouai.com/codex`) — the same shape the
first commit (`37a0d52`) used, where `^/v1/messages` mapped onto base `…/claude` and the forwarded
path did not contain `/claude`:

| incoming path | upstream base | forwarded URL |
|---|---|---|
| `/claude/v1/messages` | `LETAICODE_CLAUDE_UPSTREAM` (default `https://callyouai.com/claude`) | `LETAICODE_CLAUDE_UPSTREAM + "/v1/messages"` |
| `/chat/completions`, anything else | `LETAICODE_UPSTREAM` (default `https://callyouai.com/codex`) | `LETAICODE_UPSTREAM + path` (unchanged) |
| `GET /healthz` | — | answered locally, never forwarded |

`route(path: str) -> str` is a pure function: `/claude` prefix → base + `path[len("/claude"):]`;
otherwise → `LETAICODE_UPSTREAM + path`. It never returns `None`; `/healthz` is handled by the
HTTP handler before `route()` is consulted. Forwarding a doubled `/claude/claude/v1/messages`
would 404 at the gateway (probed), which is why the strip is part of the contract and A6 asserts
the exact URL. Unknown prefixes fall through to `/codex` exactly as today, so Gemini / 国产 /
Codex traffic is byte-identical to the current behaviour.

Both upstream env vars are read in `relay.py` **and** in `index.ts`; the extension passes its own
resolved values to the relay via the child process environment so a user override applies to both
sides from one place.

### 3.4 Catalog: per-model Anthropic flags

`CuratedMeta` gains one optional field:

```ts
/** anthropic-messages only: force thinking.type=adaptive + output_config.effort. */
adaptiveThinking?: boolean;
```

`buildModels()` emits `compat: { forceAdaptiveThinking: true }` for CLAUDECODE models with
`adaptiveThinking: true`, and `compat: { forceAdaptiveThinking: false }` otherwise. For non-CLAUDECODE
key types nothing is emitted (unchanged).

Probed capability matrix (2026-12-05, all 14 CLAUDECODE models):

| Models | adaptive | budget thinking | max output | flags |
|---|---|---|---|---|
| opus-5, opus-5-5, sonnet-5-5, sonnet-5, fable-5/5-1/5-2, opus-4-6/4-7/4-8, sonnet-4-6/4-5 | ✅ | ❌ | 128000 | `adaptiveThinking: true` |
| opus-4-5, haiku-4-5 | ❌ | ✅ | **64000** | `adaptiveThinking` omitted, `maxTokens: 64000` |

With `forceAdaptiveThinking: false`, Pi sends `thinking: {type:"enabled", budget_tokens,
display:"summarized"}` for the two legacy models; the gateway accepted that shape (200) including
with the `interleaved-thinking-2025-05-14` beta header Pi adds in that mode.

The map's purpose is twofold, and neither is "making levels visible" (the current `TLM_CLAUDE`
already leaves all seven levels visible, because `getSupportedThinkingLevels()` only hides levels
mapped to `null` and only `xhigh`/`max` need an explicit entry): (i) every level is an explicit
identity mapping so the wire `effort` is exactly the Pi level rather than the fallback; (ii)
`minimal: null` hides `minimal`, since the gateway was probed accepting `effort` ∈ {low, medium,
high, xhigh, max} and never `minimal`. `mapThinkingLevelToEffort()` consults the map first and only
then falls back (`minimal/low → low`, `medium → medium`, `high → high`, anything else → `high`),
so with the full map the fallback never fires for the six visible levels.

**`:off` does not go through the effort path at all.** Pi maps `off` to `reasoning: undefined`
(`model-runtime.js:521`), which becomes `thinkingEnabled: false`, and the Anthropic client then
sends `thinking: {type: "disabled"}` (`anthropic-messages.js:1007, 1072-1076`). That shape was probed
and accepted (200) on `claude-opus-5-5`.

### 3.5 Direct mode gets the same browser UA on both routes

`LETAICODE_DIRECT=1` currently adds a browser `User-Agent` header to every provider. That is kept
and applied to the Anthropic provider too, because the gateway's WAF has been observed to score the
UA header independently of the TLS fingerprint (Python with a browser UA gets 200 where the default
UA gets 403/1010). Relay mode is unaffected: the relay sets the UA itself.

### 3.6 Known casualty: `gpt-image-2.5-sunburst` under the CLAUDECODE key

`STATIC_CATALOG` registers `gpt-image-2.5-sunburst` with `keyType: CLAUDECODE` (`catalog.ts:135`,
confirmed by the live pricing endpoint). It is an image-generation model that today is "called"
through chat-completions on `/codex`, and the gateway rejects that call with
`未指定模型名称` / 400 on both `/codex/chat/completions` and `/claude/v1/messages` (probed
2026-12-06) — i.e. it does not work today either. Switching the provider to `anthropic-messages`
changes nothing for it on the wire, but Pi will now offer it under a provider whose transport cannot
generate images.

**Guarantee boundary:** this spec does not make `gpt-image-2.5-sunburst` work. Proper image-model
support (Pi `type: "image"` registration on a chat-completions transport, and the `gpt-image`
prefix detection) is #6's scope. `buildModels()` keeps emitting it unchanged so that A1's expected
model set is the same before and after; it is expected to stay broken and is excluded from A8–A13.

## 4. Data flow

```
Pi ──(anthropic-messages)──► baseUrl
   relay mode:  http://127.0.0.1:18081/claude ──► relay.py strips "/claude" ──(curl)──► https://callyouai.com/claude/v1/messages
   direct mode: https://callyouai.com/claude   ──(node fetch + browser UA)──► same
```

Request body for an adaptive model at level `medium`, as Pi will send it:

```json
{"model":"claude-opus-5-5","max_tokens":…,"thinking":{"type":"adaptive","display":"summarized"},
 "output_config":{"effort":"medium"},"messages":[…]}
```

Accepted by the gateway for low/medium/high and with tools present (probed).

## 5. Error handling

| Failure | Behaviour |
|---|---|
| Gateway 400 on a Claude model (unexpected shape) | Surfaces as Pi's normal assistant error; unchanged from today. |
| Relay cannot bind / died | `ensureRelay` already throws before the request; unchanged. |
| `/claude` upstream unreachable | Relay returns 502 with curl's exit text, same as today for `/codex`. |
| `LETAICODE_CLAUDE_UPSTREAM` set to a URL ending in `/v1` | Not validated; results in a 404 from the gateway (`/claude/v1/v1/messages` probed 404). Documented in the README table. |
| Stale relay from an older session still bound to the port | `ensureRelay` adopts any healthy listener (`relay.ts:62`), so a pre-change relay without `/claude` routing would forward Claude traffic to the `/codex` base. Manual acceptance (A8–A13) therefore starts from "no relay running", enforced by the shared precondition in §6. |

## 6. Acceptance matrix

| ID | 功能点 | 验收方式 | 具体验证 | 通过标准 |
|----|--------|----------|----------|----------|
| A1 | `buildModels` 为 CLAUDECODE 模型发出正确 `compat` | 自动化验证（unit） | `npm test` — `catalog.test.ts`（已加入 `package.json` test 清单，见 A14） | 12 个 adaptive 模型 `compat.forceAdaptiveThinking === true`；opus-4-5 / haiku-4-5 为 `false`；非 CLAUDECODE 模型无 `compat` 字段；`gpt-image-2.5-sunburst` 照常出现在结果里（§3.6） |
| A2 | 两个老模型的输出上限 | 自动化验证（unit） | `npm test` — `catalog.test.ts` | `claude-opus-4-5` / `claude-haiku-4-5` 的 `maxTokens === 64000`；其余 Claude 模型仍为 128000 |
| A3 | Claude 模型 `thinkingLevelMap` 覆盖六档、隐藏 minimal | 自动化验证（unit） | `npm test` — `catalog.test.ts` | `off,low,medium,high,xhigh,max` 映射到自身，`minimal === null` |
| A4 | `buildProviderSpecs` 按 transport 派生 `api` / `relayBaseUrl` / `directBaseUrl` | 自动化验证（unit） | `npm test` — `provider-specs.test.ts` | `CLAUDECODE` → `anthropic-messages`，`relayBaseUrl === http://127.0.0.1:PORT/claude`，`directBaseUrl === https://callyouai.com/claude`（默认 env）；其余三个 → `openai-completions` 且两个 base 都不含 `/claude`；`LETAICODE_CLAUDE_UPSTREAM` 覆盖生效 |
| A5 | `streamSimple` 只出现在 openai-chat spec 上 | 自动化验证（unit） | `npm test` — `provider-specs.test.ts` | anthropic spec 无 `streamSimple` 属性（`"streamSimple" in spec === false`）；openai-chat spec 的 `streamSimple` 是函数 |
| A6 | relay `route()` 按路径前缀分流并剥离 `/claude` | 自动化验证（unit） | `python3 -m unittest relay/test_relay.py` | `route("/claude/v1/messages") === "https://callyouai.com/claude/v1/messages"`；`route("/chat/completions") === "https://callyouai.com/codex/chat/completions"`；两个 env 覆盖后前缀随之变化；返回值永不等于 `LETAICODE_CLAUDE_UPSTREAM + "/claude/…"` |
| A7 | 类型检查 | 自动化验证（static） | `npm run typecheck` | 0 errors |
| A14 | 新增测试文件真的被执行 | 自动化验证（static） | `npm test 2>&1 | rg -o 'src/catalog\.test\.ts|src/provider-specs\.test\.ts' | sort -u` | `package.json` test 脚本追加 `src/catalog.test.ts src/provider-specs.test.ts`（沿用显式清单风格）；命令输出**恰好两行**，分别为这两个路径（半截清单只输出一行，判失败） |

**A8–A13 共享前置（不满足则结果无效）：**
1. 代码已在被加载的路径上——`~/.pi/agent/extensions/pi-letaicode` 是指向主 checkout 的软链（`readlink` 实证），pi 只从 `~/.pi/agent/extensions/` 与 `<cwd>/.pi/extensions/` 自动加载扩展；在 worktree 里裸跑 `pi -p` 验的是旧代码。验收前二选一：合入后 `git pull` 主 checkout；或临时把软链改指 worktree（`ln -sfn <worktree> ~/.pi/agent/extensions/pi-letaicode`，验完改回）。不要用 `pi -e <worktree>` 与全局软链并存，同 id 会双注册。
2. 无残留 relay——旧版 relay（无 `/claude` 路由）在 18081 上健康时会被 `ensureRelay` 收养（§5）。每次会话前 `pkill -f relay/relay.py || true`，或在已有会话里 `/letaicode-relay stop`。
3. 可执行时机：实现完成、typecheck 与 `npm test` 全绿之后、开 PR 之前。
4. WAF 豁免（适用于所有含 direct 模式的验收项：A9、A10 的 direct 半程）——若直连被 Cloudflare WAF 拒绝（403 / error code 1010，README 已记载的已知情形），该 direct 运行记为「不适用」并附错误原文，不视为失败；relay 模式的运行不适用此豁免。

| ID | 功能点 | 验收方式 | 具体验证 | 通过标准 |
|----|--------|----------|----------|----------|
| A8 | relay 模式下 Claude 全档位可用 | 用户实测 | 前置满足后，对 `letaicode-claude/claude-opus-5-5` 依次跑 `:off :low :medium :high :xhigh :max`（含不带后缀的默认档）各一次 `pi -p --no-session --no-tools --model … "reply with exactly: ok"` | 七次均输出 `ok`，无 400 |
| A9 | direct 模式下 Claude 全档位可用 | 用户实测 | `LETAICODE_DIRECT=1` 重复 A8。**若被 Cloudflare WAF 拒绝（403 / error code 1010，README 已记载的已知情形），本条记为「不适用」并附错误原文，不视为失败** | 同 A8，或记录为不适用 |
| A10 | 两个老模型恢复可用 | 用户实测 | relay 与 direct 各跑一次 `letaicode-claude/claude-opus-4-5:medium` 与 `claude-haiku-4-5:medium` | 输出 `ok`，无 `max_tokens` 400 |
| A11 | Codex / Gemini / 国产 provider 无回归 | 用户实测 | relay 模式：`letaicode-codex/gpt-6.2-sol:medium`、`letaicode-gemini/gemini-4-argon:medium`、`letaicode-guomo/deepseek-v4-pro-0813:high` 各一次（均为静态目录内的精确 id） | 三次均正常回复 |
| A12 | prompt cache 在 Claude 路由上生效 | 用户实测 | 在 `letaicode-claude/claude-opus-5-5` 上连续两条消息，`/cost` 或会话 jsonl 的 `usage` | 第二条消息 `cacheRead` > 0 |
| A13 | 多轮工具调用会话 | 用户实测 | relay 模式，`letaicode-claude/claude-sonnet-5-5:medium` 跑一次需要 2 次以上工具调用的任务 | 正常完成；thinking 块回放不报 400 |

**为什么 A8–A13 是用户实测而非自动化：** 它们都要打真实网关、消耗真实额度，且依赖
本机网络出口的 WAF 行为。`provider.integration.test.ts` 已经证明可以用假 `fetch` 回放
SSE 固件，但网关对请求体形状的接受与否只能在真实链路上验证。
## 7. Testability split (hard constraint for implementation)

- `src/catalog.ts`
  - `buildProviderSpecs(env: Record<string, string | undefined>): ProviderSpec[]` — pure, reads
    only its argument; returns the four specs with resolved `api` / `relayBaseUrl` / `directBaseUrl` /
    `streamSimple`. The `streamSimple` field is produced here (one call to
    `wrapStreamSimple(openAICompletionsApi().streamSimple)` per openai-chat spec) so that the
    registration object and the test target are the same object (A4–A5).
  - `buildModels(catalog, keyType)` — already pure; gains the `compat` emission (A1–A3).
- `src/index.ts` — only wiring: iterate `buildProviderSpecs(process.env)`, spread each into
  `pi.registerProvider`. No decision logic lives here; A5's assertion target is the spec object.
- `relay/relay.py`
  - `route(path) -> str` — pure function: `/claude` prefix → `LETAICODE_CLAUDE_UPSTREAM + path[7:]`, else
    `LETAICODE_UPSTREAM + path`. Unit-tested directly without opening a socket (A6). Reads the two
    env vars at call time so tests can monkeypatch `os.environ`.
  - `_forward()` — side effects only (socket + curl); not unit-tested, covered by A8–A11.
- Test boundary: everything that decides *where* a request goes and *what shape* it has is a pure
  function with a unit test; everything that performs I/O is exercised only through the manual
  matrix.

## 8. Files touched

| File | Change |
|---|---|
| `src/catalog.ts` | `adaptiveThinking` flag; `maxTokens: 64000` on the two legacy models; full `TLM_CLAUDE`; `compat` emission; `buildProviderSpecs` + `ProviderSpec` |
| `src/index.ts` | register from `buildProviderSpecs`; spread `streamSimple` only when present; pass upstream env to relay |
| `src/relay.ts` | forward `LETAICODE_CLAUDE_UPSTREAM` into the relay child env |
| `relay/relay.py` | `route()` prefix table with `/claude` strip; two upstream env vars |
| `src/catalog.test.ts` (new) | A1–A3 |
| `src/provider-specs.test.ts` (new) | A4–A5（命名对应 `buildProviderSpecs`，与既有 `provider.test.ts` 区分） |
| `relay/test_relay.py` (new) | A6 |
| `package.json` | append `src/catalog.test.ts src/provider-specs.test.ts` to the `test` script's explicit file list (A14) |
| `README.md` | `/claude` route, `LETAICODE_CLAUDE_UPSTREAM`, drop "one API format for everything", note `gpt-image-2.5-sunburst` is non-functional pending #6 |

## 9. Risks

- **Thinking-block replay across turns.** The Anthropic client replays signed thinking blocks on
  tool-use turns. The gateway has been shown to reject a mismatched shape on chat-completions; if
  it also rejects replayed adaptive blocks, A13 catches it and the fallback is
  `compat.allowEmptySignature` or dropping thinking on replay — a one-line compat flag, not a
  redesign.
- **Legacy models' budget mode.** `thinkingBudgetTokens` is clamped to `maxTokens - 1024`; with
  `maxTokens: 64000` that is fine. Verified shapes accepted.
- **Two upstream env vars drift.** Mitigated by passing the extension's resolved values into the
  relay's environment rather than reading them twice from potentially different sources.
